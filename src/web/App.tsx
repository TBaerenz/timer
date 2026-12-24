import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, PictureInPicture2, Plus, Puzzle, X } from 'lucide-react';
import type { TimerPosition, TimerRecord } from '../shared/types';
import {
  DEFAULT_DURATION_MS,
  clampPosition,
  computeRemainingMs,
  createTimer,
  getCenteredPosition,
  getSpawnPosition,
  normalizeTimer,
} from '../shared/time';
import { playFinishChime, primeAudio } from '../shared/audio';
import { TimerWidget } from '../shared/TimerWidget';
import widgetCss from '../shared/timer-widget.css?inline';
import { usePWAInstall } from './usePWAInstall';
import { useOnlineStatus } from './useOnlineStatus';

const STORAGE_KEY = 'minitimer.web.timers.v1';

interface DocumentPictureInPictureAPI {
  requestWindow: (options?: { width?: number; height?: number }) => Promise<Window>;
  window: Window | null;
}

function getDocumentPiP(): DocumentPictureInPictureAPI | null {
  if (typeof window === 'undefined') return null;
  const api = (
    window as unknown as { documentPictureInPicture?: DocumentPictureInPictureAPI }
  ).documentPictureInPicture;
  return api && typeof api.requestWindow === 'function' ? api : null;
}

function getExtensionZipUrl(): string {
  const base = import.meta.env.BASE_URL || './';
  return `${base.endsWith('/') ? base : `${base}/`}downloads/minitimer-extension.zip`;
}

function loadInitialTimers(): TimerRecord[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as TimerRecord[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((t) => ({
          ...normalizeTimer(t),
          position: clampPosition(t.position?.x ?? 100, t.position?.y ?? 100),
          pinState: { mode: 'none' },
        }));
      }
    }
  } catch {
    // Ignore storage read errors and start with a fresh timer.
  }

  return [
    createTimer({
      durationMs: DEFAULT_DURATION_MS,
      position: getCenteredPosition(),
    }),
  ];
}

export const App: React.FC = () => {
  const [timers, setTimers] = useState<TimerRecord[]>(loadInitialTimers);
  const [showExtensionModal, setShowExtensionModal] = useState(false);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pipContainer, setPipContainer] = useState<{
    win: Window;
    mount: HTMLElement;
    timerId: string;
  } | null>(null);

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const isOnline = useOnlineStatus();
  const noticeTimerRef = useRef<number | null>(null);
  const zipUrl = getExtensionZipUrl();

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 3600);
  }, []);

  // Persist timers to localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(timers));
    } catch {
      // Ignore quota errors.
    }
  }, [timers]);

  // Central completion checker: exact timestamp comparison even in throttled tabs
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

  // Clamp timers inside viewport on resize
  useEffect(() => {
    const onResize = () => {
      setTimers((prev) =>
        prev.map((t) => ({
          ...t,
          position: clampPosition(t.position.x, t.position.y),
        })),
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Close PiP window cleanly if target timer is deleted
  useEffect(() => {
    if (pipContainer && !timers.some((t) => t.id === pipContainer.timerId)) {
      pipContainer.win.close();
      setPipContainer(null);
    }
  }, [pipContainer, timers]);

  const handleAdd = useCallback((origin?: TimerRecord) => {
    primeAudio();
    setTimers((prev) => [
      ...prev,
      createTimer({
        durationMs: origin?.durationMs ?? DEFAULT_DURATION_MS,
        position: getSpawnPosition(origin?.position, prev.length),
        existingCount: prev.length,
        muted: origin?.muted ?? false,
      }),
    ]);
  }, []);

  // Close modals on Escape and spawn a new timer via Alt+T / Alt+Shift+T
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowExtensionModal(false);
        setShowInstallModal(false);
        return;
      }
      if (!e.repeat && e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyT') {
        const target = e.target as HTMLElement | null;
        const isEditable =
          target &&
          (target.isContentEditable ||
            ['input', 'textarea', 'select'].includes(target.tagName.toLowerCase()));
        if (isEditable) return;
        e.preventDefault();
        handleAdd();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleAdd]);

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

  const handleDragEnd = useCallback((id: string, pos: TimerPosition) => {
    setTimers((prev) => prev.map((t) => (t.id === id ? { ...t, position: pos } : t)));
  }, []);

  const handleInstallClick = async () => {
    if (isInstallable) {
      const result = await install();
      if (result === 'accepted') {
        showNotice('MiniTimer wird installiert.');
      }
      return;
    }
    setShowInstallModal(true);
  };

  const handleExtensionDownload = () => {
    const anchor = document.createElement('a');
    anchor.href = zipUrl;
    anchor.download = 'minitimer-extension.zip';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setShowExtensionModal(true);
  };

  const handlePopOutPiP = async () => {
    const pipApi = getDocumentPiP();
    if (!pipApi) {
      showNotice(
        'Dein Browser unterstützt kein schwebendes Picture-in-Picture-Fenster. Nutze alternativ Chrome oder die MiniTimer-Extension.',
      );
      return;
    }

    if (pipContainer) {
      pipContainer.win.close();
      setPipContainer(null);
      return;
    }

    const activeTimer =
      timers.find((t) => t.status === 'running') ?? timers[timers.length - 1];
    if (!activeTimer) {
      showNotice('Erstelle zuerst einen Timer zum Abkoppeln.');
      return;
    }

    try {
      const pipWin = await pipApi.requestWindow({ width: 224, height: 224 });
      pipWin.document.title = 'MiniTimer';
      const styleEl = pipWin.document.createElement('style');
      styleEl.textContent = `
        html, body {
          margin: 0;
          padding: 0;
          width: 100%;
          height: 100%;
          background: #090b0f;
          display: flex;
          align-items: center;
          justify-content: center;
          overflow: hidden;
        }
        ${widgetCss}
      `;
      pipWin.document.head.appendChild(styleEl);

      const mount = pipWin.document.createElement('div');
      pipWin.document.body.appendChild(mount);

      pipWin.addEventListener('pagehide', () => {
        setPipContainer(null);
      });

      setPipContainer({ win: pipWin, mount, timerId: activeTimer.id });
    } catch {
      showNotice('Das schwebende Fenster konnte nicht geöffnet werden.');
    }
  };

  const pipTimer = pipContainer
    ? timers.find((t) => t.id === pipContainer.timerId) ?? null
    : null;

  return (
    <main className="mt-canvas" aria-label="MiniTimer Arbeitsfläche">
      {timers.length === 0 ? (
        <div className="mt-empty-state">
          <button type="button" className="mt-empty-btn" onClick={() => handleAdd()}>
            <Plus size={16} aria-hidden="true" />
            <span>Neuen Timer öffnen</span>
          </button>
        </div>
      ) : (
        timers.map((timer) =>
          pipContainer?.timerId === timer.id ? null : (
            <TimerWidget
              key={timer.id}
              timer={timer}
              showPinButton={false}
              positioning="fixed"
              coords={timer.position}
              onStartPause={handleStartPause}
              onReset={handleReset}
              onAdd={handleAdd}
              onClose={handleClose}
              onUpdateDuration={handleUpdateDuration}
              onToggleMute={handleToggleMute}
              onDragEnd={handleDragEnd}
            />
          ),
        )
      )}

      {/* Document Picture-in-Picture Portal */}
      {pipContainer &&
        pipTimer &&
        createPortal(
          <TimerWidget
            timer={pipTimer}
            showPinButton={false}
            inPipWindow
            onStartPause={handleStartPause}
            onReset={handleReset}
            onAdd={handleAdd}
            onClose={() => pipContainer.win.close()}
            onUpdateDuration={handleUpdateDuration}
            onToggleMute={handleToggleMute}
          />,
          pipContainer.mount,
        )}

      {/* Discreet corner action pill with auto-fade */}
      <nav
        className={`mt-corner-pill ${
          showExtensionModal || showInstallModal ? 'mt-pill-active' : ''
        }`}
        aria-label="App- und Extension-Aktionen"
      >
        {!isInstalled && (
          <>
            <button
              type="button"
              className="mt-pill-action mt-pill-primary"
              onClick={handleInstallClick}
            >
              <Download size={14} aria-hidden="true" />
              <span>App installieren</span>
            </button>
            <span className="mt-pill-divider" aria-hidden="true" />
          </>
        )}

        <button
          type="button"
          className="mt-pill-action"
          onClick={handleExtensionDownload}
        >
          <Puzzle size={14} aria-hidden="true" />
          <span>Chrome Extension (.zip)</span>
        </button>

        <span className="mt-pill-divider" aria-hidden="true" />

        <button
          type="button"
          className="mt-pill-action mt-pill-icon-only"
          onClick={handlePopOutPiP}
          title={
            pipContainer
              ? 'Abgekoppeltes Fenster schließen'
              : 'Abkoppeln (Immer im Vordergrund)'
          }
          aria-label="Abkoppeln (Immer im Vordergrund)"
        >
          <PictureInPicture2 size={14} aria-hidden="true" />
        </button>
      </nav>

      {/* Non-intrusive toast notifications */}
      {!isOnline && (
        <div className="mt-toast mt-toast-offline" role="status">
          Offline-Modus aktiv — Timer laufen lokal weiter.
        </div>
      )}
      {isOnline && notice && (
        <div className="mt-toast" role="status">
          {notice}
        </div>
      )}

      {/* Chrome Extension 3-Step Installation Modal */}
      {showExtensionModal && (
        <div
          className="mt-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mt-ext-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowExtensionModal(false);
          }}
        >
          <div className="mt-modal">
            <div className="mt-modal-header">
              <div>
                <h2 id="mt-ext-title" className="mt-modal-title">
                  Chrome Extension installieren
                </h2>
                <p className="mt-modal-subtitle">
                  Der Download von <span className="mt-code">minitimer-extension.zip</span> wurde gestartet.
                </p>
              </div>
              <button
                type="button"
                className="mt-modal-close"
                aria-label="Schließen"
                onClick={() => setShowExtensionModal(false)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <ol className="mt-steps">
              <li className="mt-step">
                <span className="mt-step-num">1</span>
                <span>
                  Lade das Archiv herunter und <strong>entpacke die ZIP-Datei</strong> in einen
                  dauerhaften Ordner auf deinem Rechner.
                </span>
              </li>
              <li className="mt-step">
                <span className="mt-step-num">2</span>
                <span>
                  Öffne <span className="mt-code">chrome://extensions</span> und aktiviere oben rechts
                  den <strong>Entwicklermodus</strong>.
                </span>
              </li>
              <li className="mt-step">
                <span className="mt-step-num">3</span>
                <span>
                  Klicke auf <strong>„Entpackte Erweiterung laden“</strong> und wähle den entpackten
                  Ordner mit der <span className="mt-code">manifest.json</span>.
                </span>
              </li>
            </ol>

            <div className="mt-modal-footer">
              <a
                href={zipUrl}
                download="minitimer-extension.zip"
                className="mt-modal-btn"
              >
                <Download size={14} aria-hidden="true" />
                <span>Erneut laden</span>
              </a>
              <button
                type="button"
                className="mt-modal-btn mt-modal-btn-primary"
                onClick={() => setShowExtensionModal(false)}
              >
                Verstanden
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PWA Install Guide Fallback Modal */}
      {showInstallModal && (
        <div
          className="mt-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mt-pwa-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowInstallModal(false);
          }}
        >
          <div className="mt-modal">
            <div className="mt-modal-header">
              <div>
                <h2 id="mt-pwa-title" className="mt-modal-title">
                  MiniTimer als App installieren
                </h2>
                <p className="mt-modal-subtitle">
                  Starte MiniTimer als eigenständiges Fenster ohne Adress- oder Tableiste.
                </p>
              </div>
              <button
                type="button"
                className="mt-modal-close"
                aria-label="Schließen"
                onClick={() => setShowInstallModal(false)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <ol className="mt-steps">
              {isIOS ? (
                <>
                  <li className="mt-step">
                    <span className="mt-step-num">1</span>
                    <span>
                      Tippe unten in Safari auf das <strong>Teilen-Symbol</strong>.
                    </span>
                  </li>
                  <li className="mt-step">
                    <span className="mt-step-num">2</span>
                    <span>
                      Wähle <strong>„Zum Home-Bildschirm“</strong> und bestätige mit <strong>Hinzufügen</strong>.
                    </span>
                  </li>
                </>
              ) : (
                <>
                  <li className="mt-step">
                    <span className="mt-step-num">1</span>
                    <span>
                      Öffne in Chrome oder Edge das <strong>Browser-Menü</strong> oder klicke auf das
                      Installieren-Symbol rechts in der Adressleiste.
                    </span>
                  </li>
                  <li className="mt-step">
                    <span className="mt-step-num">2</span>
                    <span>
                      Wähle <strong>„MiniTimer installieren“</strong> (bzw. „Speichern und teilen“ → „Seite als App installieren“).
                    </span>
                  </li>
                </>
              )}
            </ol>

            <div className="mt-modal-footer">
              <button
                type="button"
                className="mt-modal-btn mt-modal-btn-primary"
                onClick={() => setShowInstallModal(false)}
              >
                Schließen
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
