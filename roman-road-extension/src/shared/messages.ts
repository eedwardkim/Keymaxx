// Roman Road - Message Types
// Defines the protocol between content script, background, and popup

export type KeystrokeEventType = 'keydown' | 'keyup';

export interface KeystrokeMessage {
  type: 'KEYSTROKE';
  key: string;
  event: KeystrokeEventType;
  ts: number;
}

export interface SessionStartMessage {
  type: 'SESSION_START';
  ts: number;
}

export interface SessionEndMessage {
  type: 'SESSION_END';
  ts: number;
}

export interface GetStatsMessage {
  type: 'GET_STATS';
}

export interface StatsPayload {
  captureEnabled: boolean;
  currentSession?: {
    startedAt: number;
    keystrokeCount: number;
    elapsedMs: number;
    wpm: number;
  };
  lastSession?: {
    endedAt: number;
    wpm: number;
    accuracy: number;
    keystrokeCount: number;
    rawErrorCount: number;
  };
}

export interface StatsUpdateMessage {
  type: 'STATS_UPDATE';
  data: StatsPayload;
}

export interface ToggleCaptureMessage {
  type: 'TOGGLE_CAPTURE';
  enabled: boolean;
}

export interface CaptureStatusMessage {
  type: 'CAPTURE_STATUS';
  enabled: boolean;
}

export type ContentToBackgroundMessage =
  | KeystrokeMessage
  | SessionStartMessage
  | SessionEndMessage
  | CaptureStatusMessage;

export type PopupToBackgroundMessage =
  | GetStatsMessage
  | ToggleCaptureMessage;

export type BackgroundToPopupMessage =
  | StatsUpdateMessage
  | CaptureStatusMessage;

export type Message =
  | ContentToBackgroundMessage
  | PopupToBackgroundMessage
  | BackgroundToPopupMessage;

export function isKeystrokeMessage(message: unknown): message is KeystrokeMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'KEYSTROKE' &&
    'key' in message &&
    typeof message.key === 'string' &&
    'event' in message &&
    (message.event === 'keydown' || message.event === 'keyup') &&
    'ts' in message &&
    typeof message.ts === 'number'
  );
}

export function isSessionStartMessage(message: unknown): message is SessionStartMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'SESSION_START' &&
    'ts' in message &&
    typeof message.ts === 'number'
  );
}

export function isSessionEndMessage(message: unknown): message is SessionEndMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'SESSION_END' &&
    'ts' in message &&
    typeof message.ts === 'number'
  );
}

export function isGetStatsMessage(message: unknown): message is GetStatsMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'GET_STATS'
  );
}

export function isToggleCaptureMessage(message: unknown): message is ToggleCaptureMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'TOGGLE_CAPTURE' &&
    'enabled' in message &&
    typeof message.enabled === 'boolean'
  );
}

export function isStatsUpdateMessage(message: unknown): message is StatsUpdateMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'STATS_UPDATE' &&
    'data' in message &&
    typeof message.data === 'object' &&
    message.data !== null
  );
}
