import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  ExtensionMessage,
  ExtensionStateResponse,
  TimerRecord,
} from '../shared/types';
import { computeRemainingMs, formatTime } from '../shared/time';
import './popup.css';

const PRESETS = [
  { label: '2m', ms: 2 * 60 * 1000 },
  { label: '5m', ms: 5 * 60 * 1000 },
  { label: '10m', ms: 10 * 60 * 1000 },
  { label: '25m', ms: 25 * 60 * 1000 },
];

function isRestrictedUrl(url?: string): boolean {
  if (!url) return true;
  return (
    url.startsWith('chrome://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('https://chrome.google.com/webstore') ||
    url.startsWith('https://chromewebstore.google.com')
  );
}

async function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab ?? null;
}

async function sendToTab<T>(tabId: number, message: ExtensionMessage): Promise<T | null> {
  const delays = [0, 80, 180, 350];
  let injected = false;

  for (const delay of delays) {
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay));
    }
    try {
      return (await chrome.tabs.sendMessage(tabId, message)) as T;
    } catch {
      if (!injected) {
        injected = true;
        try {
          await chrome.scripting.executeScript({
            target: { tabId },
            files: ['content.js'],
          });
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

const PopupApp: React.FC = () => {
  const [tabId, setTabId] = useState<number | null>(null);
  const [restricted, setRestricted] = useState(false);
  const [state, setState] = useState<ExtensionStateResponse | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);

  const refreshState = useCallback(async (id: number) => {
    const res = await sendToTab<ExtensionStateResponse>(id, {
      type: 'MINITIMER_GET_STATE',
    });
    if (res) {
      setState(res);
      setError(null);
    } else {
      setError('Bitte lade diesen Tab einmal neu (F5) und versuche es erneut.');
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const tab = await getActiveTab();
      if (!tab?.id || isRestrictedUrl(tab.url)) {
        setRestricted(true);
        return;
      }
      setTabId(tab.id);
      await refreshState(tab.id);
    })();
  }, [refreshState]);

  // Live countdown tick in popup
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, []);

  const handleAdd = async (durationMs?: number) => {
    if (!tabId) return;
    const res = await sendToTab<ExtensionStateResponse>(tabId, {
      type: 'MINITIMER_ADD_TIMER',
      durationMs,
    });
    if (res) {
      setState(res);
      setError(null);
      // Re-sync slightly later in case content script was still finishing mount
      window.setTimeout(() => {
        void refreshState(tabId);
      }, 160);
    } else {
      setError('Timer konnte nicht erstellt werden. Bitte lade den Tab einmal neu (F5).');
    }
  };

  const handleToggle = async (timerId: string) => {
    if (!tabId) return;
    await sendToTab(tabId, { type: 'MINITIMER_TOGGLE_TIMER', timerId });
    await refreshState(tabId);
  };

  const handleRemove = async (timerId: string) => {
    if (!tabId) return;
    await sendToTab(tabId, { type: 'MINITIMER_REMOVE_TIMER', timerId });
    await refreshState(tabId);
  };

  const handleClearAll = async () => {
    if (!tabId) return;
    await sendToTab(tabId, { type: 'MINITIMER_CLEAR_ALL' });
    await refreshState(tabId);
  };

  const timers: TimerRecord[] = state?.timers ?? [];
  const contextLabel =
    state?.contextType === 'slides' ? 'Google Slides' : 'Website';

  return (
    <div className="pp-root">
      <header className="pp-header">
        <div className="pp-brand">
          <img src="./icons/icon-48.png" alt="MiniTimer" className="pp-logo" />
          <h1 className="pp-title">MiniTimer</h1>
        </div>
        {!restricted && state && <span className="pp-context">{contextLabel}</span>}
      </header>

      {restricted ? (
        <div className="pp-notice">
          Auf geschützten Browser-Seiten (<span style={{ opacity: 0.85 }}>chrome://</span> oder
          Web Store) erlaubt Chrome keine injizierten Timer. Öffne eine normale Website oder
          Google Slides.
        </div>
      ) : (
        <>
          <button
            type="button"
            className="pp-add-btn"
            disabled={!tabId}
            onClick={() => handleAdd()}
          >
            <span>+ Timer hinzufügen</span>
          </button>

          <div className="pp-presets" role="group" aria-label="Schnellstart-Dauer">
            {PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="pp-preset"
                disabled={!tabId}
                onClick={() => handleAdd(preset.ms)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="pp-shortcut">
            Kürzel: <kbd>Alt</kbd>+<kbd>T</kbd> oder <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd>
          </div>

          {error && <div className="pp-notice">{error}</div>}

          <div className="pp-section-header">
            <span>Aktive Timer ({timers.length})</span>
            {timers.length > 0 && (
              <button type="button" className="pp-clear-btn" onClick={handleClearAll}>
                Alle schließen
              </button>
            )}
          </div>

          {timers.length === 0 ? (
            <div className="pp-empty">Noch kein Timer auf dieser Seite.</div>
          ) : (
            <div className="pp-list">
              {timers.map((timer) => {
                const rem = computeRemainingMs(timer, now);
                const pinText =
                  timer.pinState.mode === 'slide'
                    ? 'Folie'
                    : timer.pinState.mode === 'page'
                      ? 'Seite'
                      : 'Fixiert';
                return (
                  <div key={timer.id} className="pp-item">
                    <div>
                      <span className="pp-item-time">{formatTime(rem, true)}</span>
                      <span className="pp-item-meta">{pinText}</span>
                    </div>
                    <div className="pp-item-actions">
                      <button
                        type="button"
                        className="pp-icon-btn"
                        aria-label={timer.status === 'running' ? 'Pause' : 'Start'}
                        title={timer.status === 'running' ? 'Pause' : 'Start'}
                        onClick={() => handleToggle(timer.id)}
                      >
                        {timer.status === 'running' ? '❚❚' : '▶'}
                      </button>
                      <button
                        type="button"
                        className="pp-icon-btn pp-delete"
                        aria-label="Schließen"
                        title="Schließen"
                        onClick={() => handleRemove(timer.id)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
};

const rootEl = document.getElementById('popup-root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <PopupApp />
    </React.StrictMode>,
  );
}
