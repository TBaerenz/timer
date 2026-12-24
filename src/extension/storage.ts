import type { TimerRecord } from '../shared/types';
import { normalizeTimer } from '../shared/time';

const PREFIX = 'minitimer_v1::';

function storageKey(contextKey: string): string {
  return `${PREFIX}${contextKey}`;
}

export async function loadTimersForContext(contextKey: string): Promise<TimerRecord[]> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return [];
  }
  const key = storageKey(contextKey);
  try {
    const result = await chrome.storage.local.get(key);
    const raw = result[key];
    if (!Array.isArray(raw)) return [];
    const now = Date.now();
    return raw.map((item) => normalizeTimer(item as TimerRecord, now));
  } catch {
    return [];
  }
}

export async function saveTimersForContext(
  contextKey: string,
  timers: TimerRecord[],
): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return;
  }
  const key = storageKey(contextKey);
  try {
    if (timers.length === 0) {
      await chrome.storage.local.remove(key);
    } else {
      await chrome.storage.local.set({ [key]: timers });
    }
  } catch {
    // Ignore storage write errors gracefully (e.g. invalidated context after reload).
  }
}
