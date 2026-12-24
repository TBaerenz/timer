import type { TimerPosition, TimerRecord } from './types';

export const DEFAULT_DURATION_MS = 5 * 60 * 1000;
export const WIDGET_SIZE = 176;
export const SPAWN_OFFSET = 28;
export const VIEWPORT_PADDING = 10;

export function generateTimerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `mt-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function computeRemainingMs(timer: TimerRecord, now: number = Date.now()): number {
  if (timer.status === 'running' && timer.targetEndTime !== null) {
    return Math.max(0, timer.targetEndTime - now);
  }
  if (timer.status === 'finished') {
    return 0;
  }
  return Math.max(0, timer.remainingMs);
}

/**
 * Formats milliseconds as MM:SS, or HH:MM:SS when >= 60 minutes.
 * Uses ceil while running/paused so 00:01 stays visible for the final second.
 */
export function formatTime(ms: number, useCeil = true): string {
  const safeMs = Math.max(0, ms);
  const totalSeconds = useCeil ? Math.ceil(safeMs / 1000) : Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Formats duration neatly for inline edit prefill (e.g. "05:00" or "01:30:00").
 */
export function formatEditableTime(ms: number): string {
  return formatTime(ms, true);
}

/**
 * Parses flexible user time inputs:
 * - "5" -> 5 minutes
 * - "5.5" or "5,5" -> 5m 30s
 * - "05:30" or "5:30" -> 5m 30s
 * - ":45" -> 45s
 * - "1:02:30" -> 1h 2m 30s
 * - "90s" -> 90s
 * - "15m" -> 15m
 * - "1h" -> 1h
 * Returns null if invalid or <= 0.
 */
export function parseTimeInput(raw: string): number | null {
  const input = raw.trim().toLowerCase().replace(',', '.');
  if (!input) return null;

  // Explicit unit suffix (e.g., 90s, 12m, 1.5h)
  const unitMatch = input.match(/^(\d+(?:\.\d+)?)\s*(s|sec|sek|m|min|h|std)$/);
  if (unitMatch) {
    const value = Number.parseFloat(unitMatch[1]);
    const unit = unitMatch[2];
    if (!Number.isFinite(value) || value <= 0) return null;
    if (unit === 's' || unit === 'sec' || unit === 'sek') {
      return Math.min(Math.round(value * 1000), 99 * 3600 * 1000);
    }
    if (unit === 'h' || unit === 'std') {
      return Math.min(Math.round(value * 3600 * 1000), 99 * 3600 * 1000);
    }
    return Math.min(Math.round(value * 60 * 1000), 99 * 3600 * 1000);
  }

  // Colon formats: :SS, MM:SS, HH:MM:SS
  if (input.includes(':')) {
    const parts = input.split(':').map((p) => p.trim());
    if (parts.length === 2) {
      const m = parts[0] === '' ? 0 : Number.parseInt(parts[0], 10);
      const s = parts[1] === '' ? 0 : Number.parseInt(parts[1], 10);
      if (!Number.isFinite(m) || !Number.isFinite(s) || m < 0 || s < 0 || s >= 3600) {
        return null;
      }
      const totalMs = (m * 60 + s) * 1000;
      return totalMs > 0 ? Math.min(totalMs, 99 * 3600 * 1000) : null;
    }
    if (parts.length === 3) {
      const h = parts[0] === '' ? 0 : Number.parseInt(parts[0], 10);
      const m = parts[1] === '' ? 0 : Number.parseInt(parts[1], 10);
      const s = parts[2] === '' ? 0 : Number.parseInt(parts[2], 10);
      if (
        !Number.isFinite(h) ||
        !Number.isFinite(m) ||
        !Number.isFinite(s) ||
        h < 0 ||
        m < 0 ||
        s < 0
      ) {
        return null;
      }
      const totalMs = (h * 3600 + m * 60 + s) * 1000;
      return totalMs > 0 ? Math.min(totalMs, 99 * 3600 * 1000) : null;
    }
    return null;
  }

  // Plain number = minutes (supports decimal e.g. 2.5 -> 2m 30s)
  if (/^\d+(?:\.\d+)?$/.test(input)) {
    const minutes = Number.parseFloat(input);
    if (!Number.isFinite(minutes) || minutes <= 0) return null;
    return Math.min(Math.round(minutes * 60 * 1000), 99 * 3600 * 1000);
  }

  return null;
}

export function clampPosition(
  x: number,
  y: number,
  widgetWidth = WIDGET_SIZE,
  widgetHeight = WIDGET_SIZE,
  padding = VIEWPORT_PADDING,
): TimerPosition {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const maxX = Math.max(padding, vw - widgetWidth - padding);
  const maxY = Math.max(padding, vh - widgetHeight - padding);
  return {
    x: Math.round(Math.min(Math.max(padding, x), maxX)),
    y: Math.round(Math.min(Math.max(padding, y), maxY)),
  };
}

export function getCenteredPosition(
  widgetWidth = WIDGET_SIZE,
  widgetHeight = WIDGET_SIZE,
): TimerPosition {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  return clampPosition((vw - widgetWidth) / 2, (vh - widgetHeight) / 2, widgetWidth, widgetHeight);
}

export function getSpawnPosition(
  origin?: TimerPosition,
  existingCount = 0,
): TimerPosition {
  if (origin) {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const preferRight = origin.x + WIDGET_SIZE + SPAWN_OFFSET + WIDGET_SIZE <= vw - VIEWPORT_PADDING;
    const nextX = preferRight
      ? origin.x + WIDGET_SIZE + 16
      : origin.x - WIDGET_SIZE - 16;
    const nextY = origin.y + (preferRight ? 0 : SPAWN_OFFSET);
    if (nextX >= VIEWPORT_PADDING && nextX + WIDGET_SIZE <= vw - VIEWPORT_PADDING && nextY + WIDGET_SIZE <= vh - VIEWPORT_PADDING) {
      return clampPosition(nextX, nextY);
    }
    return clampPosition(origin.x + SPAWN_OFFSET, origin.y + SPAWN_OFFSET);
  }
  const base = getCenteredPosition();
  const offset = (existingCount % 6) * SPAWN_OFFSET;
  return clampPosition(base.x + offset, base.y + offset);
}

export function createTimer(options: {
  durationMs?: number;
  position?: TimerPosition;
  existingCount?: number;
  muted?: boolean;
} = {}): TimerRecord {
  const durationMs = options.durationMs ?? DEFAULT_DURATION_MS;
  return {
    id: generateTimerId(),
    durationMs,
    remainingMs: durationMs,
    targetEndTime: null,
    status: 'idle',
    position: options.position ?? getSpawnPosition(undefined, options.existingCount ?? 0),
    pinState: { mode: 'none' },
    muted: options.muted ?? false,
    createdAt: Date.now(),
  };
}

/**
 * Reconciles persisted timers on reload: if a running timer already passed targetEndTime,
 * mark it as finished instead of losing state.
 */
export function normalizeTimer(timer: TimerRecord, now: number = Date.now()): TimerRecord {
  const safeDuration = Number.isFinite(timer.durationMs) && timer.durationMs > 0
    ? timer.durationMs
    : DEFAULT_DURATION_MS;

  if (timer.status === 'running' && timer.targetEndTime !== null) {
    const rem = timer.targetEndTime - now;
    if (rem <= 0) {
      return {
        ...timer,
        durationMs: safeDuration,
        remainingMs: 0,
        targetEndTime: null,
        status: 'finished',
      };
    }
    return {
      ...timer,
      durationMs: safeDuration,
      remainingMs: rem,
    };
  }

  return {
    ...timer,
    durationMs: safeDuration,
    remainingMs: Math.max(0, Math.min(safeDuration * 2, timer.remainingMs ?? safeDuration)),
    targetEndTime: null,
  };
}
