// Roman Road - chrome.storage.local persistence layer
// Shared between the background service worker and the popup.

export const CAPTURE_ENABLED_STORAGE_KEY = 'romanRoadCaptureEnabled';
export const LAST_SESSION_SNAPSHOT_STORAGE_KEY = 'romanRoadLastSessionSnapshot';
export const SESSIONS_STORAGE_KEY = 'romanRoadSessions';

const MAX_STORED_SESSIONS = 100;

export interface CaptureSettings {
  enabled: boolean;
}

export interface LastSessionSnapshot {
  endedAt: number;
  wpm: number;
  accuracy: number;
  keystrokeCount: number;
  rawErrorCount: number;
}

export interface SessionBigramSummary {
  bigram: string;
  avgLatencyMs: number;
  count: number;
}

export interface SessionRecord {
  id: string;
  startedAt: number;
  endedAt: number;
  wpm: number;
  accuracy: number;
  keystrokeCount: number;
  rawErrorCount: number;
  slowestBigrams: SessionBigramSummary[];
}

const DEFAULT_CAPTURE_SETTINGS: CaptureSettings = {
  enabled: true,
};

function hasChromeStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);
}

export async function getCaptureSettings(): Promise<CaptureSettings> {
  if (!hasChromeStorage()) {
    return DEFAULT_CAPTURE_SETTINGS;
  }

  const result = await chrome.storage.local.get(CAPTURE_ENABLED_STORAGE_KEY);
  const rawEnabled = result[CAPTURE_ENABLED_STORAGE_KEY];

  return {
    enabled:
      typeof rawEnabled === 'boolean'
        ? rawEnabled
        : DEFAULT_CAPTURE_SETTINGS.enabled,
  };
}

export async function setCaptureEnabled(enabled: boolean): Promise<void> {
  if (!hasChromeStorage()) {
    return;
  }

  await chrome.storage.local.set({
    [CAPTURE_ENABLED_STORAGE_KEY]: enabled,
  });
}

export function onCaptureSettingsChanged(
  callback: (settings: CaptureSettings) => void
): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return () => undefined;
  }

  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string
  ) => {
    if (areaName !== 'local') return;

    const change = changes[CAPTURE_ENABLED_STORAGE_KEY];
    if (!change) return;

    callback({
      enabled:
        typeof change.newValue === 'boolean'
          ? change.newValue
          : DEFAULT_CAPTURE_SETTINGS.enabled,
    });
  };

  chrome.storage.onChanged.addListener(listener);

  return () => {
    chrome.storage.onChanged.removeListener(listener);
  };
}

export async function getLastSessionSnapshot(): Promise<LastSessionSnapshot | null> {
  if (!hasChromeStorage()) {
    return null;
  }

  const result = await chrome.storage.local.get(LAST_SESSION_SNAPSHOT_STORAGE_KEY);
  const snapshot = result[LAST_SESSION_SNAPSHOT_STORAGE_KEY];
  if (typeof snapshot !== 'object' || snapshot === null) {
    return null;
  }

  const candidate = snapshot as Partial<LastSessionSnapshot>;
  if (
    typeof candidate.endedAt !== 'number' ||
    typeof candidate.wpm !== 'number' ||
    typeof candidate.accuracy !== 'number' ||
    typeof candidate.keystrokeCount !== 'number' ||
    typeof candidate.rawErrorCount !== 'number'
  ) {
    return null;
  }

  return {
    endedAt: candidate.endedAt,
    wpm: candidate.wpm,
    accuracy: candidate.accuracy,
    keystrokeCount: candidate.keystrokeCount,
    rawErrorCount: candidate.rawErrorCount,
  };
}

export async function setLastSessionSnapshot(
  snapshot: LastSessionSnapshot
): Promise<void> {
  if (!hasChromeStorage()) {
    return;
  }

  await chrome.storage.local.set({
    [LAST_SESSION_SNAPSHOT_STORAGE_KEY]: snapshot,
  });
}

function isSessionRecord(value: unknown): value is SessionRecord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Partial<SessionRecord>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.startedAt === 'number' &&
    typeof candidate.endedAt === 'number' &&
    typeof candidate.wpm === 'number' &&
    typeof candidate.accuracy === 'number' &&
    typeof candidate.keystrokeCount === 'number' &&
    typeof candidate.rawErrorCount === 'number' &&
    Array.isArray(candidate.slowestBigrams)
  );
}

export async function getRecentSessions(limit = MAX_STORED_SESSIONS): Promise<SessionRecord[]> {
  if (!hasChromeStorage()) {
    return [];
  }

  const result = await chrome.storage.local.get(SESSIONS_STORAGE_KEY);
  const rawSessions = result[SESSIONS_STORAGE_KEY];
  if (!Array.isArray(rawSessions)) {
    return [];
  }

  return rawSessions
    .filter(isSessionRecord)
    .sort((a, b) => b.endedAt - a.endedAt)
    .slice(0, limit);
}

export async function appendSessionRecord(record: SessionRecord): Promise<void> {
  if (!hasChromeStorage()) {
    return;
  }

  const existing = await getRecentSessions();
  const next = [record, ...existing].slice(0, MAX_STORED_SESSIONS);

  await chrome.storage.local.set({
    [SESSIONS_STORAGE_KEY]: next,
  });
}
