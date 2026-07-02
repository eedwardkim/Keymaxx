// Roman Road - Background Service Worker
// Aggregates keystroke streams from content scripts into typing sessions,
// persists completed sessions to chrome.storage.local, and answers stats
// queries from the popup.

import {
  aggregateBigramStats,
  computeBigramLatencies,
  getSlowestBigrams,
} from '../lib/bigram';
import { reconstructTypedText } from '../lib/stats';
import type { KeystrokeEvent } from '../types/typing';
import type {
  CaptureStatusMessage,
  Message,
  SessionEndMessage,
  StatsPayload,
  StatsUpdateMessage,
} from '../shared/messages';
import {
  isGetStatsMessage,
  isKeystrokeMessage,
  isSessionEndMessage,
  isSessionStartMessage,
  isToggleCaptureMessage,
} from '../shared/messages';
import {
  appendSessionRecord,
  getCaptureSettings,
  getLastSessionSnapshot,
  setCaptureEnabled,
  setLastSessionSnapshot,
} from '../shared/storage';

const MIN_SESSION_KEYDOWNS = 20;
const MIN_SESSION_WORDS = 5;
const SLOWEST_BIGRAMS_PER_SESSION = 10;

console.log('[Roman Road] Service worker initialized');

interface ActiveSessionState {
  startedAt: number | null;
  keystrokes: KeystrokeEvent[];
  lastEventAt: number | null;
}

const activeSessions = new Map<string, ActiveSessionState>();

function createEmptySessionState(): ActiveSessionState {
  return {
    startedAt: null,
    keystrokes: [],
    lastEventAt: null,
  };
}

function getSessionKey(sender: chrome.runtime.MessageSender): string {
  if (typeof sender.tab?.id === 'number') {
    return `${sender.tab.id}:${sender.frameId ?? 0}`;
  }

  if (typeof sender.documentId === 'string' && sender.documentId.length > 0) {
    return sender.documentId;
  }

  if (typeof sender.url === 'string' && sender.url.length > 0) {
    return sender.url;
  }

  return 'global';
}

function getOrCreateSessionState(sessionKey: string): ActiveSessionState {
  const existing = activeSessions.get(sessionKey);
  if (existing) {
    return existing;
  }

  const nextState = createEmptySessionState();
  activeSessions.set(sessionKey, nextState);
  return nextState;
}

function countPrintableKeydowns(keystrokes: KeystrokeEvent[]): number {
  return keystrokes.filter(
    (event) =>
      event.type === 'keydown' &&
      (event.key.length === 1 || event.key === 'Backspace')
  ).length;
}

function countCharacterKeydowns(keystrokes: KeystrokeEvent[]): number {
  return keystrokes.filter(
    (event) => event.type === 'keydown' && event.key.length === 1
  ).length;
}

function countWords(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0).length;
}

function countBackspaces(keystrokes: KeystrokeEvent[]): number {
  return keystrokes.filter(
    (event) => event.type === 'keydown' && event.key === 'Backspace'
  ).length;
}

function computeLiveWpm(
  startedAt: number | null,
  keystrokes: KeystrokeEvent[]
): number {
  if (!startedAt) {
    return 0;
  }

  const elapsedMs = Math.max(0, Date.now() - startedAt);
  const durationMinutes = elapsedMs / 60000;
  if (durationMinutes <= 0) {
    return 0;
  }

  return Math.round(countCharacterKeydowns(keystrokes) / 5 / durationMinutes);
}

function getMostRecentActiveSession(): ActiveSessionState | null {
  let latest: ActiveSessionState | null = null;

  for (const session of activeSessions.values()) {
    if (session.startedAt === null) {
      continue;
    }

    if (!latest || (session.lastEventAt ?? 0) > (latest.lastEventAt ?? 0)) {
      latest = session;
    }
  }

  return latest;
}

async function buildStatsPayload(): Promise<StatsPayload> {
  const activeSession = getMostRecentActiveSession();
  const [lastSession, captureSettings] = await Promise.all([
    getLastSessionSnapshot(),
    getCaptureSettings(),
  ]);

  return {
    captureEnabled: captureSettings.enabled,
    currentSession: activeSession?.startedAt
      ? {
          startedAt: activeSession.startedAt,
          keystrokeCount: countPrintableKeydowns(activeSession.keystrokes),
          elapsedMs: Math.max(0, Date.now() - activeSession.startedAt),
          wpm: computeLiveWpm(activeSession.startedAt, activeSession.keystrokes),
        }
      : undefined,
    lastSession: lastSession ?? undefined,
  };
}

function broadcastMessage(message: Message): void {
  try {
    chrome.runtime.sendMessage(message, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    return;
  }
}

async function updateActionBadge(payload?: StatsPayload): Promise<void> {
  const stats = payload ?? (await buildStatsPayload());

  if (!stats.captureEnabled) {
    await chrome.action.setBadgeText({ text: 'OFF' });
    await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
    return;
  }

  if (stats.currentSession) {
    const liveCount = stats.currentSession.keystrokeCount;
    await chrome.action.setBadgeText({
      text: liveCount > 99 ? '99+' : `${Math.max(1, liveCount)}`,
    });
    await chrome.action.setBadgeBackgroundColor({ color: '#059669' });
    return;
  }

  await chrome.action.setBadgeText({ text: '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
}

async function broadcastStatsUpdate(): Promise<void> {
  const payload = await buildStatsPayload();
  const message: StatsUpdateMessage = {
    type: 'STATS_UPDATE',
    data: payload,
  };
  await updateActionBadge(payload);
  broadcastMessage(message);
}

function generateSessionId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

async function persistCompletedSession(
  startedAt: number,
  endedAt: number,
  keystrokes: KeystrokeEvent[]
): Promise<void> {
  if (keystrokes.length < 2) {
    return;
  }

  const printableKeydowns = countPrintableKeydowns(keystrokes);
  if (printableKeydowns < MIN_SESSION_KEYDOWNS) {
    return;
  }

  const typedText = reconstructTypedText(keystrokes);
  if (countWords(typedText) < MIN_SESSION_WORDS) {
    return;
  }

  const latencies = computeBigramLatencies(keystrokes);
  const bigramStats = aggregateBigramStats(latencies);
  const slowestBigrams = getSlowestBigrams(
    bigramStats,
    SLOWEST_BIGRAMS_PER_SESSION
  ).map((stat) => ({
    bigram: stat.bigram,
    avgLatencyMs: Math.round(stat.avgLatency),
    count: stat.count,
  }));

  const characterCount = countCharacterKeydowns(keystrokes);
  const durationMinutes = Math.max(0, endedAt - startedAt) / 60000;
  const wpm =
    durationMinutes > 0 ? Math.round(characterCount / 5 / durationMinutes) : 0;
  const backspaceCount = countBackspaces(keystrokes);
  const accuracy =
    characterCount > 0
      ? Math.max(
          0,
          Math.round(((characterCount - backspaceCount) / characterCount) * 100)
        )
      : 100;

  await appendSessionRecord({
    id: generateSessionId(),
    startedAt,
    endedAt,
    wpm,
    accuracy,
    keystrokeCount: printableKeydowns,
    rawErrorCount: backspaceCount,
    slowestBigrams,
  });

  await setLastSessionSnapshot({
    endedAt,
    wpm,
    accuracy,
    keystrokeCount: printableKeydowns,
    rawErrorCount: backspaceCount,
  });

  console.log(
    `[Roman Road] Session saved: ${wpm} WPM, ${accuracy}% accuracy, ${printableKeydowns} keystrokes`
  );
}

async function handleSessionEnd(
  sender: chrome.runtime.MessageSender,
  message: SessionEndMessage
): Promise<void> {
  const sessionKey = getSessionKey(sender);
  const state = activeSessions.get(sessionKey);
  if (!state?.startedAt) {
    activeSessions.delete(sessionKey);
    await broadcastStatsUpdate();
    return;
  }

  const startedAt = state.startedAt;
  const keystrokes = [...state.keystrokes];
  activeSessions.delete(sessionKey);

  try {
    await persistCompletedSession(startedAt, message.ts, keystrokes);
  } finally {
    await broadcastStatsUpdate();
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (isSessionStartMessage(message)) {
    const sessionKey = getSessionKey(sender);
    activeSessions.set(sessionKey, {
      startedAt: message.ts,
      keystrokes: [],
      lastEventAt: message.ts,
    });
    void broadcastStatsUpdate();
    return false;
  }

  if (isKeystrokeMessage(message)) {
    const sessionKey = getSessionKey(sender);
    const state = getOrCreateSessionState(sessionKey);
    if (state.startedAt === null) {
      state.startedAt = message.ts;
    }

    state.keystrokes.push({
      key: message.key,
      timestamp: message.ts,
      type: message.event,
    });
    state.lastEventAt = message.ts;
    void broadcastStatsUpdate();
    return false;
  }

  if (isSessionEndMessage(message)) {
    void handleSessionEnd(sender, message);
    return false;
  }

  if (isToggleCaptureMessage(message)) {
    void (async () => {
      await setCaptureEnabled(message.enabled);
      await updateActionBadge();
      const response: CaptureStatusMessage = {
        type: 'CAPTURE_STATUS',
        enabled: message.enabled,
      };
      sendResponse(response);
    })();
    return true;
  }

  if (isGetStatsMessage(message)) {
    void (async () => {
      const data = await buildStatsPayload();
      await updateActionBadge(data);
      const response: StatsUpdateMessage = {
        type: 'STATS_UPDATE',
        data,
      };
      sendResponse(response);
    })();
    return true;
  }

  return false;
});

void updateActionBadge();
