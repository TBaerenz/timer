export type TimerStatus = 'idle' | 'running' | 'paused' | 'finished';

export type PinMode = 'none' | 'page' | 'slide';

export interface TimerPosition {
  x: number;
  y: number;
}

export interface PinState {
  mode: PinMode;
  /** Google Slides ID (e.g. "id.p" or "id.g123...") when mode === 'slide' */
  slideId?: string;
  /** 1-based slide number fallback for reliable Editor <-> Present mode matching */
  slideIndex?: number;
  /** Relative offset to the slide container/viewport (0..1) */
  slideRelX?: number;
  slideRelY?: number;
  /** Document coordinates (viewport + scroll) when mode === 'page' */
  pageX?: number;
  pageY?: number;
  /** Anchor scroll offsets of the detected scroll container when mode === 'page' */
  scrollAnchorX?: number;
  scrollAnchorY?: number;
}

export interface TimerRecord {
  id: string;
  durationMs: number;
  remainingMs: number;
  targetEndTime: number | null;
  status: TimerStatus;
  position: TimerPosition;
  pinState: PinState;
  muted: boolean;
  createdAt: number;
}

export type ExtensionContextType = 'slides' | 'page';

export interface ExtensionMessage {
  type:
    | 'MINITIMER_ADD_TIMER'
    | 'MINITIMER_GET_STATE'
    | 'MINITIMER_REMOVE_TIMER'
    | 'MINITIMER_CLEAR_ALL'
    | 'MINITIMER_TOGGLE_TIMER'
    | 'MINITIMER_ENSURE_LOADED';
  durationMs?: number;
  timerId?: string;
}

export interface ExtensionStateResponse {
  contextType: ExtensionContextType;
  contextKey: string;
  slideId: string | null;
  timers: TimerRecord[];
}
