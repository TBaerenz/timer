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
  subscribeSlideChange,
} from './slideDetector';
import { findScrollContainerAt, getScrollOffsets } from './scrollAnchor';
import { loadTimersForContext, saveTimersForContext } from './storage';

const HOST_ID = 'minitimer-extension-root';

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

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select';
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

    // Legacy fallback using stored pageX/pageY
    const docScroll = getScrollOffsets(null);
    return {
      x: Math.round((timer.pinState.pageX ?? timer.position.x + docScroll.x) - docScroll.x),
      y: Math.round((timer.pinState.pageY ?? timer.position.y + docScroll.y) - docScroll.y),
    };
  }, []);

  // Direct 60/120fps DOM update on scroll (no React re-render overhead)
  const applyScrollPositions = useCallback(() => {
    for (const timer of timersRef.current) {
      if (timer.pinState.mode !== 'page') continue;
      if (draggingIdsRef.current.has(timer.id)) continue;
      const el = shadowRoot.querySelector<HTMLElement>(
        `[data-minitimer-id="${timer.id}"]`,
      );
      if (!el) continue;
      const pos = getPagePinnedViewportPos(timer);
      el.style.left = `${pos.x}px`;
      el.style.top = `${pos.y}px`;
    }
  }, [getPagePinnedViewportPos, shadowRoot]);

  // Initial load from chrome.storage.local
  useEffect(() => {
    let active = true;
    loadTimersForContext(context.key).then((saved) => {
      if (!active) return;
      setTimers(saved);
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
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;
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
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [context.key]);

  // Subscribe to Google Slides navigation (Editor + Present/Fullscreen)
  useEffect(() => {
    if (context.type !== 'slides') return;
    return subscribeSlideChange((info) => {
      setCurrentSlide({ id: info.id, index: info.index });
    });
  }, [context.type]);

  // Move host into/out of fullscreen Top Layer when entering/exiting Google Slides Present mode
  useEffect(() => {
    const onFullscreenChange = () => {
      ensureHostParent();
      if (context.type === 'slides') {
        const latest = detectCurrentSlide();
        setCurrentSlide({ id: latest.id, index: latest.index });
      }
      setViewportVersion((v) => v + 1);
      window.requestAnimationFrame(applyScrollPositions);
    };
    ensureHostParent();
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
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

  // In-page keyboard shortcut Alt+T (works even if global command isn't bound or during Google Slides)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyT') {
        if (isEditableElement(e.target)) return;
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
              visiblePos = clampPosition(
                getPagePinnedViewportPos(t).x,
                getPagePinnedViewportPos(t).y,
              );
              scrollContainersRef.current.delete(t.id);
            } else if (t.pinState.mode === 'slide') {
              const rect = getSlideViewportRect();
              visiblePos = clampPosition(
                rect.left + (t.pinState.slideRelX ?? 0.5) * rect.width,
                rect.top + (t.pinState.slideRelY ?? 0.5) * rect.height,
              );
            }
            return {
              ...t,
              position: visiblePos,
              pinState: { mode: 'none' },
            };
          }

          // Pin contextually: Google Slides -> slide pinning (stores both slideId and slideIndex)
          if (context.type === 'slides') {
            const detected = detectCurrentSlide();
            const slideId = detected.id || slideRef.current.id || 'slide-default';
            const slideIndex = detected.index ?? slideRef.current.index ?? undefined;
            const rect = getSlideViewportRect();
            const relX = rect.width > 0 ? (t.position.x - rect.left) / rect.width : 0.5;
            const relY = rect.height > 0 ? (t.position.y - rect.top) / rect.height : 0.5;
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
          return {
            ...t,
            position: viewportPos,
            pinState: {
              ...t.pinState,
              slideRelX: rect.width > 0 ? (viewportPos.x - rect.left) / rect.width : 0.5,
              slideRelY: rect.height > 0 ? (viewportPos.y - rect.top) / rect.height : 0.5,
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

  // Chrome Extension messaging API (popup / background command <-> content script)
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;

    const listener = (
      message: ExtensionMessage,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response: unknown) => void,
    ) => {
      switch (message.type) {
        case 'MINITIMER_ENSURE_LOADED': {
          sendResponse({ ok: true });
          return false;
        }
        case 'MINITIMER_GET_STATE': {
          const response: ExtensionStateResponse = {
            contextType: context.type,
            contextKey: context.key,
            slideId: slideRef.current.id,
            timers: timersRef.current,
          };
          sendResponse(response);
          return false;
        }
        case 'MINITIMER_ADD_TIMER': {
          primeAudio();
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
          sendResponse(response);
          return false;
        }
        case 'MINITIMER_REMOVE_TIMER': {
          if (message.timerId) {
            handleClose(message.timerId);
          }
          sendResponse({ ok: true });
          return false;
        }
        case 'MINITIMER_TOGGLE_TIMER': {
          if (message.timerId) {
            handleStartPause(message.timerId);
          }
          sendResponse({ ok: true });
          return false;
        }
        case 'MINITIMER_CLEAR_ALL': {
          scrollContainersRef.current.clear();
          setTimers([]);
          sendResponse({ ok: true });
          return false;
        }
        default:
          return false;
      }
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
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
          coords = clampPosition(
            slideRect.left + (timer.pinState.slideRelX ?? 0.5) * slideRect.width,
            slideRect.top + (timer.pinState.slideRelY ?? 0.5) * slideRect.height,
          );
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

function mountMiniTimerExtension(): void {
  if (document.getElementById(HOST_ID)) {
    return;
  }

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText =
    'all: initial; position: fixed; inset: 0; width: 0; height: 0; overflow: visible; pointer-events: none; z-index: 2147483647;';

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
