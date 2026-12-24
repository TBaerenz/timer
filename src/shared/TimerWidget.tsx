import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { TimerPosition, TimerRecord } from './types';
import {
  WIDGET_SIZE,
  clampPosition,
  computeRemainingMs,
  formatEditableTime,
  formatTime,
  parseTimeInput,
} from './time';
import { primeAudio } from './audio';

const RING_RADIUS = 81;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export interface TimerWidgetProps {
  timer: TimerRecord;
  /** Render the contextual Pin button (Chrome Extension only). */
  showPinButton?: boolean;
  /** Tooltip label when pinned (e.g., "An Folie angepinnt" or "An Seite angepinnt"). */
  pinLabel?: string;
  /** Position strategy used by the widget container. */
  positioning?: 'fixed' | 'absolute';
  /** Rendered left/top coordinates in px (viewport for fixed, document for absolute). */
  coords?: TimerPosition;
  /** Optional Document PiP rendering mode (centered inside PiP popup). */
  inPipWindow?: boolean;
  onStartPause: (id: string) => void;
  onReset: (id: string) => void;
  onAdd: (origin: TimerRecord) => void;
  onClose: (id: string) => void;
  onUpdateDuration: (id: string, durationMs: number) => void;
  onToggleMute: (id: string) => void;
  onTogglePin?: (id: string) => void;
  onDragMove?: (id: string, viewportPos: TimerPosition) => void;
  onDragEnd?: (id: string, viewportPos: TimerPosition) => void;
}

export const TimerWidget: React.FC<TimerWidgetProps> = ({
  timer,
  showPinButton = false,
  pinLabel,
  positioning = 'fixed',
  coords,
  inPipWindow = false,
  onStartPause,
  onReset,
  onAdd,
  onClose,
  onUpdateDuration,
  onToggleMute,
  onTogglePin,
  onDragMove,
  onDragEnd,
}) => {
  const [displayMs, setDisplayMs] = useState<number>(() => computeRemainingMs(timer));
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [showPinHoverTooltip, setShowPinHoverTooltip] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const progressCircleRef = useRef<SVGCircleElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    offsetX: number;
    offsetY: number;
    captured: boolean;
    moved: boolean;
    lastViewportX: number;
    lastViewportY: number;
  } | null>(null);
  const lastTapRef = useRef<number>(0);
  const editSessionRef = useRef<boolean>(false);

  // Smooth requestAnimationFrame loop updating both SVG ring and text readout
  useEffect(() => {
    const syncVisuals = () => {
      const rem = computeRemainingMs(timer);
      setDisplayMs((prev) => {
        const prevSec = Math.ceil(prev / 1000);
        const nextSec = Math.ceil(rem / 1000);
        if (prevSec !== nextSec || rem === 0 || timer.status !== 'running') {
          return rem;
        }
        return prev;
      });
      if (progressCircleRef.current) {
        const ratio = timer.durationMs > 0 ? Math.min(1, Math.max(0, rem / timer.durationMs)) : 0;
        const offset = RING_CIRCUMFERENCE * (1 - ratio);
        progressCircleRef.current.style.strokeDashoffset = `${offset}`;
      }
    };

    syncVisuals();

    if (timer.status !== 'running') {
      return;
    }

    let rafId = 0;
    const tick = () => {
      syncVisuals();
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [timer.status, timer.targetEndTime, timer.remainingMs, timer.durationMs]);

  useEffect(() => {
    if (!isEditing) return;
    editSessionRef.current = true;
    const focusInput = () => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      }
    };
    focusInput();
    const rafId = window.requestAnimationFrame(focusInput);
    return () => window.cancelAnimationFrame(rafId);
  }, [isEditing]);

  const dragCleanupRef = useRef<(() => void) | null>(null);

  const cancelPendingDrag = useCallback(() => {
    if (dragCleanupRef.current) {
      dragCleanupRef.current();
      dragCleanupRef.current = null;
    }
    dragStateRef.current = null;
    setIsDragging(false);
  }, []);

  useEffect(() => {
    return () => {
      if (dragCleanupRef.current) {
        dragCleanupRef.current();
        dragCleanupRef.current = null;
      }
    };
  }, []);

  const startEditing = useCallback(() => {
    if (editSessionRef.current) return;
    cancelPendingDrag();
    editSessionRef.current = true;
    setDraft(formatEditableTime(computeRemainingMs(timer) || timer.durationMs));
    setIsEditing(true);
  }, [cancelPendingDrag, timer]);

  const commitEdit = useCallback(() => {
    if (!editSessionRef.current) return;
    editSessionRef.current = false;
    const parsed = parseTimeInput(draft);
    if (parsed !== null) {
      onUpdateDuration(timer.id, parsed);
    }
    setIsEditing(false);
  }, [draft, onUpdateDuration, timer.id]);

  const cancelEdit = useCallback(() => {
    editSessionRef.current = false;
    setIsEditing(false);
  }, []);

  const handleTimePointerUp = (e: React.PointerEvent) => {
    if (isEditing) return;
    const now = Date.now();
    // Handles double-tap on touch AND acts as a Shadow-DOM-safe fallback for double-click
    if (now - lastTapRef.current < 360) {
      e.stopPropagation();
      lastTapRef.current = 0;
      startEditing();
      return;
    }
    lastTapRef.current = now;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (inPipWindow || isEditing) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    const target = e.target as HTMLElement | null;
    if (target && target.closest('button, input, .mt-center')) {
      return;
    }

    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;

    cancelPendingDrag();

    const drag = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      captured: false,
      moved: false,
      lastViewportX: rect.left,
      lastViewportY: rect.top,
    };
    dragStateRef.current = drag;

    const onWindowPointerMove = (moveEvent: PointerEvent) => {
      const current = dragStateRef.current;
      if (!current || current.pointerId !== moveEvent.pointerId) return;

      if (!current.moved) {
        const dist = Math.hypot(
          moveEvent.clientX - current.startClientX,
          moveEvent.clientY - current.startClientY,
        );
        if (dist < 6) {
          return;
        }
        current.moved = true;
        setIsDragging(true);
      }

      const clamped = clampPosition(
        moveEvent.clientX - current.offsetX,
        moveEvent.clientY - current.offsetY,
        WIDGET_SIZE,
        WIDGET_SIZE,
      );
      current.lastViewportX = clamped.x;
      current.lastViewportY = clamped.y;

      if (onDragMove) {
        onDragMove(timer.id, clamped);
      } else if (rootRef.current) {
        if (positioning === 'absolute') {
          rootRef.current.style.left = `${clamped.x + window.scrollX}px`;
          rootRef.current.style.top = `${clamped.y + window.scrollY}px`;
        } else {
          rootRef.current.style.left = `${clamped.x}px`;
          rootRef.current.style.top = `${clamped.y}px`;
        }
      }
    };

    const finishWindowDrag = (upEvent?: PointerEvent) => {
      const current = dragStateRef.current;
      if (!current) return;
      if (upEvent && current.pointerId !== upEvent.pointerId) return;

      if (dragCleanupRef.current) {
        dragCleanupRef.current();
        dragCleanupRef.current = null;
      }
      dragStateRef.current = null;

      if (current.moved) {
        setIsDragging(false);
        if (onDragEnd) {
          onDragEnd(timer.id, { x: current.lastViewportX, y: current.lastViewportY });
        }
      }
    };

    const onWindowBlur = () => finishWindowDrag();

    window.addEventListener('pointermove', onWindowPointerMove, true);
    window.addEventListener('pointerup', finishWindowDrag, true);
    window.addEventListener('pointercancel', finishWindowDrag, true);
    window.addEventListener('blur', onWindowBlur);

    dragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onWindowPointerMove, true);
      window.removeEventListener('pointerup', finishWindowDrag, true);
      window.removeEventListener('pointercancel', finishWindowDrag, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  };

  const formatted = formatTime(displayMs, true);
  const isLong = formatted.length > 5;
  const isPinned = timer.pinState.mode !== 'none';
  const isSlidePinned = timer.pinState.mode === 'slide';
  const ratio =
    timer.durationMs > 0 ? Math.min(1, Math.max(0, displayMs / timer.durationMs)) : 0;
  const initialDashOffset = RING_CIRCUMFERENCE * (1 - ratio);

  const effectiveLeft = coords ? coords.x : timer.position.x;
  const effectiveTop = coords ? coords.y : timer.position.y;

  const style: React.CSSProperties = inPipWindow
    ? { position: 'relative' }
    : {
        position: positioning,
        left: `${effectiveLeft}px`,
        top: `${effectiveTop}px`,
      };

  const classes = [
    'mt-widget',
    `mt-${timer.status}`,
    isDragging ? 'mt-dragging' : '',
    isPinned ? 'mt-has-pin' : '',
    inPipWindow ? 'mt-pip-mode' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const resolvedPinLabel =
    pinLabel ??
    (timer.pinState.mode === 'slide'
      ? 'An Folie angepinnt'
      : timer.pinState.mode === 'page'
        ? 'An Seite angepinnt'
        : 'Anpinnen');

  const showReset =
    (timer.status === 'paused' || timer.status === 'finished') &&
    Math.ceil(displayMs / 1000) < Math.ceil(timer.durationMs / 1000);

  return (
    <div
      ref={rootRef}
      data-minitimer-id={timer.id}
      className={classes}
      style={style}
      role="group"
      aria-label={`MiniTimer ${formatted}`}
      onPointerDown={handlePointerDown}
    >
      {/* Outer SVG progress ring */}
      <svg className="mt-ring-svg" viewBox="0 0 176 176" aria-hidden="true">
        <circle className="mt-ring-track" cx="88" cy="88" r={RING_RADIUS} />
        <circle
          ref={progressCircleRef}
          className="mt-ring-progress"
          cx="88"
          cy="88"
          r={RING_RADIUS}
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={initialDashOffset}
        />
      </svg>

      <div className="mt-inner">
        {/* Top micro icon row: [Pin (extension only)] [+] [×] */}
        <div className="mt-top-controls">
          {showPinButton && onTogglePin && (
            <button
              type="button"
              className={`mt-btn mt-btn-pin ${isPinned ? 'mt-pinned' : ''} ${
                isSlidePinned ? 'mt-pinned-slide' : ''
              }`}
              aria-label={resolvedPinLabel}
              aria-pressed={isPinned}
              title={resolvedPinLabel}
              onClick={() => onTogglePin(timer.id)}
              onMouseEnter={() => setShowPinHoverTooltip(true)}
              onMouseLeave={() => setShowPinHoverTooltip(false)}
              onFocus={() => setShowPinHoverTooltip(true)}
              onBlur={() => setShowPinHoverTooltip(false)}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill={isPinned ? 'currentColor' : 'none'}
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 17v5" />
                <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1z" />
              </svg>
            </button>
          )}

          <button
            type="button"
            className="mt-btn"
            aria-label="Neuer Timer"
            title="Neuer Timer"
            onClick={() => onAdd(timer)}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 5v14" />
              <path d="M5 12h14" />
            </svg>
          </button>

          <button
            type="button"
            className="mt-btn mt-btn-close"
            aria-label="Timer schließen"
            title="Schließen"
            onClick={() => onClose(timer.id)}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>

        {/* Center time readout with double-click inline edit */}
        <div
          className="mt-center"
          onPointerDown={(e) => {
            e.stopPropagation();
            cancelPendingDrag();
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            startEditing();
          }}
          onPointerUp={handleTimePointerUp}
          onClick={(e) => {
            if (e.detail >= 2 && !isEditing) {
              e.preventDefault();
              e.stopPropagation();
              startEditing();
            }
          }}
          title="Doppelklick zum Bearbeiten"
        >
          {isEditing ? (
            <input
              ref={inputRef}
              type="text"
              inputMode="text"
              className="mt-time-input"
              aria-label="Timer-Zeit eingeben (z. B. 5 oder 05:30)"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitEdit}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelEdit();
                }
                e.stopPropagation();
                e.nativeEvent.stopImmediatePropagation();
              }}
              onKeyUp={(e) => {
                e.stopPropagation();
                e.nativeEvent.stopImmediatePropagation();
              }}
              onKeyPress={(e) => {
                e.stopPropagation();
                e.nativeEvent.stopImmediatePropagation();
              }}
            />
          ) : (
            <span className={`mt-time ${isLong ? 'mt-time-long' : ''}`}>{formatted}</span>
          )}
        </div>

        {/* Bottom controls: [Mute] [Start/Pause] [Reset if elapsed] */}
        <div className="mt-bottom-controls">
          <button
            type="button"
            className="mt-btn mt-btn-ghost"
            aria-label={timer.muted ? 'Ton aktivieren' : 'Ton stummschalten'}
            title={timer.muted ? 'Ton aktivieren' : 'Ton stummschalten'}
            onClick={() => onToggleMute(timer.id)}
          >
            {timer.muted ? (
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" />
                <line x1="22" x2="16" y1="9" y2="15" />
                <line x1="16" x2="22" y1="9" y2="15" />
              </svg>
            ) : (
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" />
                <path d="M16 9a5 5 0 0 1 0 6" />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="mt-btn mt-btn-primary"
            aria-label={
              timer.status === 'running'
                ? 'Pause'
                : timer.status === 'finished'
                  ? 'Neu starten'
                  : 'Start'
            }
            title={
              timer.status === 'running'
                ? 'Pause'
                : timer.status === 'finished'
                  ? 'Neu starten'
                  : 'Start'
            }
            onClick={() => {
              primeAudio();
              onStartPause(timer.id);
            }}
          >
            {timer.status === 'running' ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                <rect x="6" y="4" width="4.5" height="16" rx="1.4" />
                <rect x="13.5" y="4" width="4.5" height="16" rx="1.4" />
              </svg>
            ) : timer.status === 'finished' ? (
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
              </svg>
            ) : (
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="currentColor"
                style={{ marginLeft: '1.5px' }}
              >
                <path d="M7 4.8v14.4a1 1 0 0 0 1.52.85l11.4-7.2a1 1 0 0 0 0-1.7L8.52 3.95A1 1 0 0 0 7 4.8z" />
              </svg>
            )}
          </button>

          {showReset ? (
            <button
              type="button"
              className="mt-btn mt-btn-ghost"
              aria-label="Zurücksetzen"
              title="Zurücksetzen"
              onClick={() => onReset(timer.id)}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
              </svg>
            </button>
          ) : (
            <span style={{ width: '26px', height: '26px', display: 'inline-block' }} aria-hidden="true" />
          )}
        </div>
      </div>

      {/* Tooltip badge when pinned in Chrome Extension */}
      {showPinButton && isPinned && (
        <div
          className={`mt-pin-tooltip mt-show-on-hover ${
            showPinHoverTooltip ? 'mt-force-show' : ''
          }`}
          role="status"
        >
          {resolvedPinLabel}
        </div>
      )}
    </div>
  );
};
