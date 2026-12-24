import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  ExtensionMessage,
  ExtensionStateResponse,
  TimerPosition,
  TimerRecord,
} from '../shared/types';
import {
  DEFAULT_DURATION_MS,
  WIDGET_SIZE,
  clampPosition,
  computeRemainingMs,
  createTimer,
  getSpawnPosition,
} from '../shared/time';
import { playFinishChime, primeAudio } from '../shared/audio';
import { TimerWidget } from '../shared/TimerWidget';
import widgetCss from '../shared/timer-widget.css?inline';
import {
  detectCurrentSlide,
  doesTimerMatchSlide,
  getPageContext,
  getSlideViewportRect,
  rectsDiffer,
  subscribeSlideChange,
  type ViewportRect,
} from './slideDetector';
import { findScrollContainerAt, getScrollOffsets } from './scrollAnchor';
import { loadTimersForContext, saveTimersForContext } from './storage';

const HOST_ID = 'minitimer-extension-root';
const PING_EVENT = 'minitimer-ping';
const ALIVE_ATTR = 'data-mt-alive';

type MessageHandler = (message: ExtensionMessage) => unknown;

interface RuntimeBridge {
  handleMessage: MessageHandler | null;
  pendingAdds: Array<number | undefined>;
}

const runtimeBridge: RuntimeBridge = {
  handleMessage: null,
  pendingAdds: [],
};

function getFullscreenElement(): Element | null {
  return (
    document.fullscreenElement ||
    (document as unknown as { webkitFullscreenElement?: Element | null })
      .webkitFullscreenElement ||
    null
  );
}

/**
 * Keeps the Shadow DOM host inside the active fullscreen Top Layer (e.g. Google Slides Present mode)
 * so slide-pinned timers remain visible above the fullscreen presentation canvas.
 */
function ensureHostParent(): void {
  const host = document.getElementById(HOST_ID);
  if (!host) return;
  const fsEl = getFullscreenElement();
  const targetParent =
    fsEl && fsEl.tagName !== 'IFRAME' ? fsEl : document.documentElement;
  if (host.parentElement !== targetParent) {
    targetParent.appendChild(host);
  }
}

function isEditableEvent(event: KeyboardEvent): boolean {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const rawTarget = path[0] ?? event.target;
  if (!(rawTarget instanceof HTMLElement)) return false;
  if (rawTarget.isContentEditable) return true;
  const tag = rawTarget.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select';
}

function isRuntimeValid(): boolean {
  try {
    return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

interface ExtensionOverlayProps {
  shadowRoot: ShadowRoot;
}

const ExtensionOverlay: React.FC<ExtensionOverlayProps> = ({ shadowRoot }) => {
  const [context] = useState(() => getPageContext());
  const [currentSlide, setCurrentSlide] = useState(() => ({
    id: context.slideId,
    index: context.slideIndex,
  }));
  const [timers, setTimers] = useState<TimerRecord[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [viewportVersion, setViewportVersion] = useState(0);

  const timersRef = useRef<TimerRecord[]>(timers);
  const slideRef = useRef(currentSlide);
  const lastSlideRectRef = useRef<ViewportRect | null>(null);
  const scrollContainersRef = useRef<Map<string, Element | null>>(new Map());
  const draggingIdsRef = useRef<Set<string>>(new Set());
  const lastSpawnAtRef = useRef<number>(0);
  const skipNextStorageSaveRef = useRef<boolean>(false);

  useEffect(() => {
    timersRef.current = timers;
  }, [timers]);

  useEffect(() => {
    slideRef.current = currentSlide;
  }, [currentSlide]);

  // Compute live viewport coordinates for a page-pinned timer based on its scroll container
  const getPagePinnedViewportPos = useCallback((timer: TimerRecord): TimerPosition => {
    let container = scrollContainersRef.current.get(timer.id);
    if (container === undefined) {
      container = null;
      scrollContainersRef.current.set(timer.id, container);
    }
    const current = getScrollOffsets(container);
    const hasAnchor =
      typeof timer.pinState.scrollAnchorX === 'number' &&
      typeof timer.pinState.scrollAnchorY === 'number';

    if (hasAnchor) {
      const dx = current.x - (timer.pinState.scrollAnchorX ?? 0);
      const dy = current.y - (timer.pinState.scrollAnchorY ?? 0);
      return {
        x: Math.round(timer.position.x - dx),
        y: Math.round(timer.position.y - dy),
      };
    }

    const docScroll = getScrollOffsets(null);
    return {
      x: Math.round((timer.pinState.pageX ?? timer.position.x + docScroll.x) - docScroll.x),
      y: Math.round((timer.pinState.pageY ?? timer.position.y + docScroll.y) - docScroll.y),
    };
  }, []);

  const getSlidePinnedViewportPos = useCallback(
    (timer: TimerRecord, rect: ViewportRect): TimerPosition => {
      const relX = timer.pinState.slideRelX ?? 0.5;
      const relY = timer.pinState.slideRelY ?? 0.5;
      const targetCenterX = rect.left + relX * rect.width;
      const targetCenterY = rect.top + relY * rect.height;
      return clampPosition(
        targetCenterX - WIDGET_SIZE / 2,
        targetCenterY - WIDGET_SIZE / 2,
        WIDGET_SIZE,
        WIDGET_SIZE,
        4,
      );
    },
    [],
  );

  // Direct 60/120fps DOM update for BOTH page-pinned (scroll) and slide-pinned (zoom/resize/Present exit)
  const applyScrollPositions = useCallback(() => {
    const slideRect = context.type === 'slides' ? getSlideViewportRect() : null;
    if (slideRect) {
      lastSlideRectRef.current = slideRect;
    }

    for (const timer of timersRef.current) {
      if (draggingIdsRef.current.has(timer.id)) continue;
      const el = shadowRoot.querySelector<HTMLElement>(
        `[data-minitimer-id="${timer.id}"]`,
      );
      if (!el) continue;

      if (timer.pinState.mode === 'page') {
        const pos = getPagePinnedViewportPos(timer);
        el.style.left = `${pos.x}px`;
        el.style.top = `${pos.y}px`;
      } else if (timer.pinState.mode === 'slide' && slideRect) {
        const pos = getSlidePinnedViewportPos(timer, slideRect);
        el.style.left = `${pos.x}px`;
        el.style.top = `${pos.y}px`;
      }
    }
  }, [context.type, getPagePinnedViewportPos, getSlidePinnedViewportPos, shadowRoot]);

  // Initial load from chrome.storage.local (merges any timers queued before hydration finished)
  useEffect(() => {
    let active = true;
    loadTimersForContext(context.key).then((saved) => {
      if (!active) return;
      setTimers((prev) => {
        if (prev.length === 0) return saved;
        const existingIds = new Set(prev.map((t) => t.id));
        const merged = [...saved.filter((t) => !existingIds.has(t.id)), ...prev];
        return merged;
      });
      setHydrated(true);
    });
    return () => {
      active = false;
    };
  }, [context.key]);

  // Persist updates to chrome.storage.local
  useEffect(() => {
    if (!hydrated) return;
    if (skipNextStorageSaveRef.current) {
      skipNextStorageSaveRef.current = false;
      return;
    }
    void saveTimersForContext(context.key, timers);
  }, [context.key, hydrated, timers]);

  // Keep multiple tabs of the same presentation/site in sync (e.g. Edit tab + Present tab)
  useEffect(() => {
    if (!isRuntimeValid() || !chrome.storage?.onChanged) return;
    const targetKey = `minitimer_v1::${context.key}`;
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local' || !changes[targetKey]) return;
      const nextVal = changes[targetKey].newValue;
      const nextTimers = Array.isArray(nextVal) ? (nextVal as TimerRecord[]) : [];
      if (JSON.stringify(nextTimers) === JSON.stringify(timersRef.current)) {
        return;
      }
      skipNextStorageSaveRef.current = true;
      setTimers(nextTimers);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => {
      try {
        chrome.storage.onChanged.removeListener(listener);
      } catch {
        // Ignore invalidated context errors on cleanup.
      }
    };
  }, [context.key]);

  // Subscribe to Google Slides navigation AND continuous slide geometry tracking
  // (catches zoom, filmstrip toggle, toolbar resize, and exiting/entering Present mode)
  useEffect(() => {
    if (context.type !== 'slides') return;
    const unsubscribeSlides = subscribeSlideChange((info) => {
      setCurrentSlide({ id: info.id, index: info.index });
      window.requestAnimationFrame(applyScrollPositions);
    });

    const rectPollId = window.setInterval(() => {
      const nextRect = getSlideViewportRect();
      if (rectsDiffer(lastSlideRectRef.current, nextRect)) {
        lastSlideRectRef.current = nextRect;
        applyScrollPositions();
      }
    }, 120);

    return () => {
      unsubscribeSlides();
      window.clearInterval(rectPollId);
    };
  }, [applyScrollPositions, context.type]);

  // Move host into/out of fullscreen Top Layer when entering/exiting Google Slides Present mode
  // and settle slide coordinates over the next 600ms while Google Slides animates its layout.
  useEffect(() => {
    const timeouts: number[] = [];
    const onFullscreenChange = () => {
      ensureHostParent();
      if (context.type === 'slides') {
        const latest = detectCurrentSlide();
        setCurrentSlide({ id: latest.id, index: latest.index });
      }
      setViewportVersion((v) => v + 1);
      window.requestAnimationFrame(applyScrollPositions);
      for (const delay of [80, 220, 450, 700]) {
        const id = window.setTimeout(() => {
          ensureHostParent();
          if (context.type === 'slides') {
            const latest = detectCurrentSlide();
            setCurrentSlide({ id: latest.id, index: latest.index });
          }
          setViewportVersion((v) => v + 1);
          applyScrollPositions();
        }, delay);
        timeouts.push(id);
      }
    };
    ensureHostParent();
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      for (const id of timeouts) window.clearTimeout(id);
    };
  }, [applyScrollPositions, context.type]);

  // Universal capture-phase scroll listener (handles window, body, AND inner SPA scroll containers)
  useEffect(() => {
    let rafId = 0;
    const schedule = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        applyScrollPositions();
      });
    };

    window.addEventListener('scroll', schedule, { passive: true });
    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    return () => {
      window.removeEventListener('scroll', schedule);
      document.removeEventListener('scroll', schedule, { capture: true });
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [applyScrollPositions]);

  // Central completion checker: ticks via targetEndTime even when a slide-pinned timer is hidden
  useEffect(() => {
    const interval = window.setInterval(() => {
      const now = Date.now();
      let shouldChime = false;
      setTimers((prev) => {
        let changed = false;
        const next = prev.map((t) => {
          if (t.status === 'running' && t.targetEndTime !== null && now >= t.targetEndTime) {
            changed = true;
            if (!t.muted) {
              shouldChime = true;
            }
            return {
              ...t,
              remainingMs: 0,
              targetEndTime: null,
              status: 'finished' as const,
            };
          }
          return t;
        });
        return changed ? next : prev;
      });
      if (shouldChime) {
        playFinishChime();
      }
    }, 200);

    return () => window.clearInterval(interval);
  }, []);

  // Re-clamp viewport positions and update slide/scroll coords on resize
  useEffect(() => {
    const onResize = () => {
      setViewportVersion((v) => v + 1);
      setTimers((prev) =>
        prev.map((t) =>
          t.pinState.mode === 'none'
            ? { ...t, position: clampPosition(t.position.x, t.position.y) }
            : t,
        ),
      );
      window.requestAnimationFrame(applyScrollPositions);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [applyScrollPositions]);

  // Sync DOM positions whenever timers change
  useEffect(() => {
    window.requestAnimationFrame(applyScrollPositions);
  }, [applyScrollPositions, timers]);

  const addTimer = useCallback((options: { durationMs?: number; origin?: TimerRecord } = {}) => {
    const now = Date.now();
    if (now - lastSpawnAtRef.current < 120 && !options.origin) {
      return null;
    }
    lastSpawnAtRef.current = now;

    const existing = timersRef.current;
    const newTimer = createTimer({
      durationMs: options.durationMs ?? options.origin?.durationMs ?? DEFAULT_DURATION_MS,
      position: getSpawnPosition(options.origin?.position, existing.length),
      existingCount: existing.length,
      muted: options.origin?.muted ?? false,
    });
    setTimers((prev) => [...prev, newTimer]);
    return newTimer;
  }, []);

  // Flush any timers queued by messages arriving before React finished mounting
  useEffect(() => {
    if (runtimeBridge.pendingAdds.length > 0) {
      const queued = runtimeBridge.pendingAdds.splice(0);
      for (const durationMs of queued) {
        addTimer({ durationMs });
      }
    }
  }, [addTimer]);

  // In-page keyboard shortcut Alt+T (works even if global command isn't bound or during Google Slides)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableEvent(e)) {
        return;
      }
      if (e.repeat) return;
      const isTKey = e.code === 'KeyT' || e.key.toLowerCase() === 't';
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && isTKey) {
        e.preventDefault();
        primeAudio();
        addTimer();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [addTimer]);

  const handleStartPause = useCallback((id: string) => {
    const now = Date.now();
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        if (t.status === 'running') {
          return {
            ...t,
            status: 'paused',
            remainingMs: computeRemainingMs(t, now),
            targetEndTime: null,
          };
        }
        const restartFrom =
          t.status === 'finished' || t.remainingMs <= 0 ? t.durationMs : t.remainingMs;
        return {
          ...t,
          status: 'running',
          remainingMs: restartFrom,
          targetEndTime: now + restartFrom,
        };
      }),
    );
  }, []);

  const handleReset = useCallback((id: string) => {
    setTimers((prev) =>
      prev.map((t) =>
        t.id === id
          ? {
              ...t,
              status: 'idle',
              remainingMs: t.durationMs,
              targetEndTime: null,
            }
          : t,
      ),
    );
  }, []);

  const handleClose = useCallback((id: string) => {
    scrollContainersRef.current.delete(id);
    draggingIdsRef.current.delete(id);
    setTimers((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleUpdateDuration = useCallback((id: string, durationMs: number) => {
    const now = Date.now();
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        if (t.status === 'running') {
          return {
            ...t,
            durationMs,
            remainingMs: durationMs,
            targetEndTime: now + durationMs,
          };
        }
        return {
          ...t,
          durationMs,
          remainingMs: durationMs,
          targetEndTime: null,
          status: 'idle',
        };
      }),
    );
  }, []);

  const handleToggleMute = useCallback((id: string) => {
    setTimers((prev) => prev.map((t) => (t.id === id ? { ...t, muted: !t.muted } : t)));
  }, []);

  const handleTogglePin = useCallback(
    (id: string) => {
      setTimers((prev) =>
        prev.map((t) => {
          if (t.id !== id) return t;

          // Unpin -> keep timer exactly at its currently visible viewport position
          if (t.pinState.mode !== 'none') {
            let visiblePos = t.position;
            if (t.pinState.mode === 'page') {
              const livePos = getPagePinnedViewportPos(t);
              visiblePos = clampPosition(livePos.x, livePos.y);
              scrollContainersRef.current.delete(t.id);
            } else if (t.pinState.mode === 'slide') {
              const rect = getSlideViewportRect();
              visiblePos = getSlidePinnedViewportPos(t, rect);
            }
            return {
              ...t,
              position: visiblePos,
              pinState: { mode: 'none' },
            };
          }

          // Pin contextually: Google Slides -> anchor widget CENTER relative to exact slide rect
          if (context.type === 'slides') {
            const detected = detectCurrentSlide();
            const slideId = detected.id || slideRef.current.id || 'slide-default';
            const slideIndex = detected.index ?? slideRef.current.index ?? undefined;
            const rect = getSlideViewportRect();
            const centerX = t.position.x + WIDGET_SIZE / 2;
            const centerY = t.position.y + WIDGET_SIZE / 2;
            const relX = rect.width > 0 ? (centerX - rect.left) / rect.width : 0.5;
            const relY = rect.height > 0 ? (centerY - rect.top) / rect.height : 0.5;
            return {
              ...t,
              pinState: {
                mode: 'slide',
                slideId,
                slideIndex,
                slideRelX: relX,
                slideRelY: relY,
              },
            };
          }

          // Pin contextually: Normal website -> anchor to nearest actual scroll container (or document)
          const scrollContainer = findScrollContainerAt(t.position.x, t.position.y);
          scrollContainersRef.current.set(t.id, scrollContainer);
          const containerOffsets = getScrollOffsets(scrollContainer);
          const docOffsets = getScrollOffsets(null);
          return {
            ...t,
            pinState: {
              mode: 'page',
              pageX: Math.round(t.position.x + docOffsets.x),
              pageY: Math.round(t.position.y + docOffsets.y),
              scrollAnchorX: containerOffsets.x,
              scrollAnchorY: containerOffsets.y,
            },
          };
        }),
      );
    },
    [context.type, getPagePinnedViewportPos],
  );

  const handleDragMove = useCallback(
    (id: string, viewportPos: TimerPosition) => {
      draggingIdsRef.current.add(id);
      const el = shadowRoot.querySelector<HTMLElement>(`[data-minitimer-id="${id}"]`);
      if (el) {
        el.style.left = `${viewportPos.x}px`;
        el.style.top = `${viewportPos.y}px`;
      }
    },
    [shadowRoot],
  );

  const handleDragEnd = useCallback((id: string, viewportPos: TimerPosition) => {
    draggingIdsRef.current.delete(id);
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        if (t.pinState.mode === 'page') {
          const scrollContainer = findScrollContainerAt(viewportPos.x, viewportPos.y);
          scrollContainersRef.current.set(t.id, scrollContainer);
          const containerOffsets = getScrollOffsets(scrollContainer);
          const docOffsets = getScrollOffsets(null);
          return {
            ...t,
            position: viewportPos,
            pinState: {
              ...t.pinState,
              pageX: Math.round(viewportPos.x + docOffsets.x),
              pageY: Math.round(viewportPos.y + docOffsets.y),
              scrollAnchorX: containerOffsets.x,
              scrollAnchorY: containerOffsets.y,
            },
          };
        }
        if (t.pinState.mode === 'slide') {
          const rect = getSlideViewportRect();
          const centerX = viewportPos.x + WIDGET_SIZE / 2;
          const centerY = viewportPos.y + WIDGET_SIZE / 2;
          return {
            ...t,
            position: viewportPos,
            pinState: {
              ...t.pinState,
              slideRelX: rect.width > 0 ? (centerX - rect.left) / rect.width : 0.5,
              slideRelY: rect.height > 0 ? (centerY - rect.top) / rect.height : 0.5,
            },
          };
        }
        return {
          ...t,
          position: viewportPos,
        };
      }),
    );
  }, []);

  // Wire live React callbacks into the synchronously registered chrome.runtime.onMessage bridge
  useEffect(() => {
    runtimeBridge.handleMessage = (message: ExtensionMessage) => {
      switch (message.type) {
        case 'MINITIMER_ENSURE_LOADED':
          return { ok: true };
        case 'MINITIMER_GET_STATE': {
          const response: ExtensionStateResponse = {
            contextType: context.type,
            contextKey: context.key,
            slideId: slideRef.current.id,
            timers: timersRef.current,
          };
          return response;
        }
        case 'MINITIMER_ADD_TIMER': {
          primeAudio();
          ensureHostParent();
          const created = addTimer({ durationMs: message.durationMs });
          const nextTimers = created
            ? [...timersRef.current, created]
            : timersRef.current;
          const response: ExtensionStateResponse = {
            contextType: context.type,
            contextKey: context.key,
            slideId: slideRef.current.id,
            timers: nextTimers,
          };
          return response;
        }
        case 'MINITIMER_REMOVE_TIMER':
          if (message.timerId) handleClose(message.timerId);
          return { ok: true };
        case 'MINITIMER_TOGGLE_TIMER':
          if (message.timerId) handleStartPause(message.timerId);
          return { ok: true };
        case 'MINITIMER_CLEAR_ALL':
          scrollContainersRef.current.clear();
          setTimers([]);
          return { ok: true };
        default:
          return { ok: false };
      }
    };
    return () => {
      runtimeBridge.handleMessage = null;
    };
  }, [addTimer, context.key, context.type, handleClose, handleStartPause]);

  // Compute render coordinates (depends on viewportVersion so resize/fullscreen updates coords)
  void viewportVersion;
  const slideRect = context.type === 'slides' ? getSlideViewportRect() : null;

  return (
    <>
      {timers.map((timer) => {
        // Hide slide-pinned timers when viewing a different slide (they keep running via targetEndTime)
        if (
          timer.pinState.mode === 'slide' &&
          context.type === 'slides' &&
          !doesTimerMatchSlide(
            timer.pinState.slideId,
            timer.pinState.slideIndex,
            currentSlide.id,
            currentSlide.index,
          )
        ) {
          return null;
        }

        let coords: TimerPosition = timer.position;

        if (timer.pinState.mode === 'page') {
          coords = getPagePinnedViewportPos(timer);
        } else if (timer.pinState.mode === 'slide' && slideRect) {
          coords = getSlidePinnedViewportPos(timer, slideRect);
        }

        const pinLabel =
          timer.pinState.mode === 'slide'
            ? 'An Folie angepinnt'
            : timer.pinState.mode === 'page'
              ? 'An Seite angepinnt'
              : context.type === 'slides'
                ? 'An aktuelle Folie pinnen'
                : 'An Seite pinnen';

        return (
          <TimerWidget
            key={timer.id}
            timer={timer}
            showPinButton
            pinLabel={pinLabel}
            positioning="fixed"
            coords={coords}
            onStartPause={handleStartPause}
            onReset={handleReset}
            onAdd={(origin) => addTimer({ origin })}
            onClose={handleClose}
            onUpdateDuration={handleUpdateDuration}
            onToggleMute={handleToggleMute}
            onTogglePin={handleTogglePin}
            onDragMove={handleDragMove}
            onDragEnd={handleDragEnd}
          />
        );
      })}
    </>
  );
};

function registerSyncMessageBridge(): void {
  if (!isRuntimeValid() || !chrome.runtime?.onMessage) return;

  chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
    if (runtimeBridge.handleMessage) {
      sendResponse(runtimeBridge.handleMessage(message));
      return false;
    }

    // React hasn't finished its first effect yet; handle immediately so callers never hit a race.
    if (message.type === 'MINITIMER_ENSURE_LOADED') {
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === 'MINITIMER_ADD_TIMER') {
      runtimeBridge.pendingAdds.push(message.durationMs);
      const ctx = getPageContext();
      sendResponse({
        contextType: ctx.type,
        contextKey: ctx.key,
        slideId: ctx.slideId,
        timers: [],
      } satisfies ExtensionStateResponse);
      return false;
    }
    if (message.type === 'MINITIMER_GET_STATE') {
      const ctx = getPageContext();
      sendResponse({
        contextType: ctx.type,
        contextKey: ctx.key,
        slideId: ctx.slideId,
        timers: [],
      } satisfies ExtensionStateResponse);
      return false;
    }
    sendResponse({ ok: true });
    return false;
  });
}

function mountMiniTimerExtension(): void {
  const existingHost = document.getElementById(HOST_ID);
  if (existingHost) {
    // Ping the existing host across isolated worlds using a shared DOM attribute.
    // After an extension reload in chrome://extensions, the old instance's chrome.runtime.id
    // is invalidated and won't answer — so we remove the stale host and mount the live one.
    existingHost.setAttribute(ALIVE_ATTR, 'no');
    existingHost.dispatchEvent(new Event(PING_EVENT));
    if (existingHost.getAttribute(ALIVE_ATTR) === 'yes') {
      return;
    }
    existingHost.remove();
  }

  registerSyncMessageBridge();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText =
    'display: block !important; position: fixed !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; margin: 0 !important; padding: 0 !important; border: 0 !important; overflow: visible !important; pointer-events: none !important; z-index: 2147483647 !important; visibility: visible !important; opacity: 1 !important;';

  host.addEventListener(PING_EVENT, () => {
    if (isRuntimeValid()) {
      host.setAttribute(ALIVE_ATTR, 'yes');
    }
  });

  const fsEl = getFullscreenElement();
  const initialParent =
    fsEl && fsEl.tagName !== 'IFRAME' ? fsEl : document.documentElement;
  initialParent.appendChild(host);

  const shadowRoot = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = widgetCss;
  shadowRoot.appendChild(styleEl);

  const mountPoint = document.createElement('div');
  shadowRoot.appendChild(mountPoint);

  createRoot(mountPoint).render(<ExtensionOverlay shadowRoot={shadowRoot} />);
}

mountMiniTimerExtension();
