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
  getPageContext,
  getSlideViewportRect,
  subscribeSlideChange,
} from './slideDetector';
import { loadTimersForContext, saveTimersForContext } from './storage';

const HOST_ID = 'minitimer-extension-root';

const ExtensionOverlay: React.FC = () => {
  const [context] = useState(() => getPageContext());
  const [currentSlideId, setCurrentSlideId] = useState<string | null>(context.slideId);
  const [timers, setTimers] = useState<TimerRecord[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [viewportVersion, setViewportVersion] = useState(0);

  const timersRef = useRef<TimerRecord[]>(timers);
  const slideIdRef = useRef<string | null>(currentSlideId);

  useEffect(() => {
    timersRef.current = timers;
  }, [timers]);

  useEffect(() => {
    slideIdRef.current = currentSlideId;
  }, [currentSlideId]);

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
    void saveTimersForContext(context.key, timers);
  }, [context.key, hydrated, timers]);

  // Subscribe to Google Slides slide switches
  useEffect(() => {
    if (context.type !== 'slides') return;
    return subscribeSlideChange((nextSlideId) => {
      setCurrentSlideId(nextSlideId);
    });
  }, [context.type]);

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

  // Re-clamp viewport positions and slide-relative coordinates on resize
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
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const addTimer = useCallback((options: { durationMs?: number; origin?: TimerRecord } = {}) => {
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

          // Unpin -> back to fixed viewport coordinates at current visible screen spot
          if (t.pinState.mode !== 'none') {
            let visiblePos = t.position;
            if (t.pinState.mode === 'page') {
              visiblePos = clampPosition(
                (t.pinState.pageX ?? t.position.x + window.scrollX) - window.scrollX,
                (t.pinState.pageY ?? t.position.y + window.scrollY) - window.scrollY,
              );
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

          // Pin contextually: Google Slides -> slide pinning
          if (context.type === 'slides') {
            const slideId = slideIdRef.current || getPageContext().slideId || 'slide-default';
            const rect = getSlideViewportRect();
            const relX = rect.width > 0 ? (t.position.x - rect.left) / rect.width : 0.5;
            const relY = rect.height > 0 ? (t.position.y - rect.top) / rect.height : 0.5;
            return {
              ...t,
              pinState: {
                mode: 'slide',
                slideId,
                slideRelX: relX,
                slideRelY: relY,
              },
            };
          }

          // Pin contextually: Normal website -> document coordinate pinning
          return {
            ...t,
            pinState: {
              mode: 'page',
              pageX: Math.round(t.position.x + window.scrollX),
              pageY: Math.round(t.position.y + window.scrollY),
            },
          };
        }),
      );
    },
    [context.type],
  );

  const handleDragEnd = useCallback((id: string, viewportPos: TimerPosition) => {
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        if (t.pinState.mode === 'page') {
          return {
            ...t,
            position: viewportPos,
            pinState: {
              ...t.pinState,
              pageX: Math.round(viewportPos.x + window.scrollX),
              pageY: Math.round(viewportPos.y + window.scrollY),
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

  // Chrome Extension messaging API (popup <-> content script)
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
            slideId: slideIdRef.current,
            timers: timersRef.current,
          };
          sendResponse(response);
          return false;
        }
        case 'MINITIMER_ADD_TIMER': {
          primeAudio();
          const created = addTimer({ durationMs: message.durationMs });
          const nextTimers = [...timersRef.current, created];
          const response: ExtensionStateResponse = {
            contextType: context.type,
            contextKey: context.key,
            slideId: slideIdRef.current,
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

  // Compute render coordinates (depends on viewportVersion so resize updates slide-pinned coords)
  void viewportVersion;
  const slideRect = context.type === 'slides' ? getSlideViewportRect() : null;

  return (
    <>
      {timers.map((timer) => {
        // Hide slide-pinned timers when viewing a different slide (they keep running via targetEndTime)
        if (
          timer.pinState.mode === 'slide' &&
          context.type === 'slides' &&
          currentSlideId &&
          timer.pinState.slideId &&
          timer.pinState.slideId !== currentSlideId
        ) {
          return null;
        }

        let positioning: 'fixed' | 'absolute' = 'fixed';
        let coords: TimerPosition = timer.position;

        if (timer.pinState.mode === 'page') {
          positioning = 'absolute';
          coords = {
            x: timer.pinState.pageX ?? timer.position.x + window.scrollX,
            y: timer.pinState.pageY ?? timer.position.y + window.scrollY,
          };
        } else if (timer.pinState.mode === 'slide' && slideRect) {
          positioning = 'fixed';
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
            positioning={positioning}
            coords={coords}
            onStartPause={handleStartPause}
            onReset={handleReset}
            onAdd={(origin) => addTimer({ origin })}
            onClose={handleClose}
            onUpdateDuration={handleUpdateDuration}
            onToggleMute={handleToggleMute}
            onTogglePin={handleTogglePin}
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
    'all: initial; position: absolute; top: 0; left: 0; width: 0; height: 0; overflow: visible; pointer-events: none; z-index: 2147483647;';

  document.documentElement.appendChild(host);

  const shadowRoot = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = widgetCss;
  shadowRoot.appendChild(styleEl);

  const mountPoint = document.createElement('div');
  shadowRoot.appendChild(mountPoint);

  createRoot(mountPoint).render(<ExtensionOverlay />);
}

mountMiniTimerExtension();
