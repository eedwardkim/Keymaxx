import { useCallback, useEffect, useState } from 'react';

import type { Message, StatsPayload, StatsUpdateMessage } from '../shared/messages';
import { isStatsUpdateMessage } from '../shared/messages';
import { getRecentSessions, type SessionRecord } from '../shared/storage';

type TabId = 'live' | 'sessions' | 'bigrams' | 'drills';

const tabs: { id: TabId; label: string }[] = [
  { id: 'live', label: 'Live' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'bigrams', label: 'Bigrams' },
  { id: 'drills', label: 'Drills' },
];

const STATS_REFRESH_INTERVAL_MS = 1000;

function hasRuntime(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.sendMessage);
}

async function sendMessage<T>(message: Message): Promise<T | null> {
  if (!hasRuntime()) return null;

  try {
    const response = (await chrome.runtime.sendMessage(message)) as T | undefined;
    return response ?? null;
  } catch {
    return null;
  }
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60)
    .toString()
    .padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function formatTime(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(timestamp);
}

function MetricCard({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="rounded-lg border border-zinc-700 bg-zinc-800/60 p-3">
      <div className="text-xs text-zinc-400 mb-1">{label}</div>
      <div
        className={`text-xl font-bold ${accent ? 'text-blue-400' : 'text-white'}`}
      >
        {value}
      </div>
    </div>
  );
}

function LiveTab({ stats }: { stats: StatsPayload | null }) {
  const currentSession = stats?.currentSession;
  const lastSession = stats?.lastSession;

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-blue-400/20 bg-zinc-800/80 p-3">
        <div className="text-xs font-semibold text-blue-400">
          {currentSession
            ? `Live since ${formatTime(currentSession.startedAt)}`
            : 'Ready for Google Docs'}
        </div>
        <div className="mt-1 text-sm text-zinc-300">
          {currentSession
            ? 'Typing session in progress'
            : 'Open Google Docs and start typing. A session begins after a few seconds of continuous typing.'}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <MetricCard
          label="Live WPM"
          value={currentSession ? `${currentSession.wpm}` : '--'}
          accent
        />
        <MetricCard
          label="Keystrokes"
          value={currentSession ? `${currentSession.keystrokeCount}` : '0'}
        />
        <MetricCard
          label="Elapsed"
          value={currentSession ? formatElapsed(currentSession.elapsedMs) : '00:00'}
        />
        <MetricCard
          label="Last Accuracy"
          value={lastSession ? `${lastSession.accuracy}%` : '--'}
        />
      </div>

      <div className="rounded-lg border border-zinc-700 bg-zinc-800/60 p-3">
        <div className="text-xs font-semibold text-white mb-2">
          Last session
        </div>
        {lastSession ? (
          <div className="text-xs text-zinc-300 flex flex-col gap-1">
            <div className="flex justify-between">
              <span className="text-zinc-400">Ended</span>
              <span>{formatTime(lastSession.endedAt)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-400">WPM</span>
              <span>{lastSession.wpm}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-400">Accuracy</span>
              <span>{lastSession.accuracy}%</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-400">Keystrokes</span>
              <span>{lastSession.keystrokeCount}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-400">Corrections</span>
              <span>{lastSession.rawErrorCount}</span>
            </div>
          </div>
        ) : (
          <p className="text-xs text-zinc-400">
            No completed sessions yet. Sessions are saved after you stop typing.
          </p>
        )}
      </div>
    </div>
  );
}

function SessionsTab({ sessions }: { sessions: SessionRecord[] }) {
  if (sessions.length === 0) {
    return (
      <p className="text-sm text-zinc-400">
        No sessions recorded yet. Type in Google Docs to record your first
        session.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {sessions.map((session) => (
        <div
          key={session.id}
          className="rounded-lg border border-zinc-700 bg-zinc-800/60 p-3 flex items-center justify-between"
        >
          <div>
            <div className="text-xs text-zinc-400">
              {formatTime(session.endedAt)}
            </div>
            <div className="text-xs text-zinc-500 mt-0.5">
              {session.keystrokeCount} keys · {session.rawErrorCount} corrections
            </div>
          </div>
          <div className="text-right">
            <div className="text-lg font-bold text-blue-400">
              {session.wpm}
              <span className="text-xs font-normal text-zinc-400"> wpm</span>
            </div>
            <div className="text-xs text-zinc-400">{session.accuracy}% acc</div>
          </div>
        </div>
      ))}
    </div>
  );
}

interface AggregatedBigram {
  bigram: string;
  avgLatencyMs: number;
  count: number;
}

function aggregateBigrams(sessions: SessionRecord[]): AggregatedBigram[] {
  const totals = new Map<string, { weightedLatency: number; count: number }>();

  for (const session of sessions) {
    for (const entry of session.slowestBigrams) {
      const existing = totals.get(entry.bigram) ?? {
        weightedLatency: 0,
        count: 0,
      };
      existing.weightedLatency += entry.avgLatencyMs * entry.count;
      existing.count += entry.count;
      totals.set(entry.bigram, existing);
    }
  }

  return [...totals.entries()]
    .map(([bigram, { weightedLatency, count }]) => ({
      bigram,
      avgLatencyMs: Math.round(weightedLatency / count),
      count,
    }))
    .sort((a, b) => b.avgLatencyMs - a.avgLatencyMs)
    .slice(0, 12);
}

function BigramsTab({ sessions }: { sessions: SessionRecord[] }) {
  const bigrams = aggregateBigrams(sessions);

  if (bigrams.length === 0) {
    return (
      <p className="text-sm text-zinc-400">
        Your slowest letter combinations will appear here after your first
        recorded session.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between text-xs text-zinc-500 px-2 pb-1">
        <span>Bigram</span>
        <span>Avg latency</span>
      </div>
      {bigrams.map((entry) => (
        <div
          key={entry.bigram}
          className="rounded border border-zinc-700/60 bg-zinc-800/40 px-2 py-1.5 flex items-center justify-between"
        >
          <span className="font-mono text-sm text-white">
            {entry.bigram.replace(/ /g, '␣')}
          </span>
          <span className="text-xs text-zinc-300">
            {entry.avgLatencyMs} ms
            <span className="text-zinc-500"> · {entry.count}×</span>
          </span>
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('live');
  const [stats, setStats] = useState<StatsPayload | null>(null);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);

  const refreshStats = useCallback(async () => {
    const response = await sendMessage<StatsUpdateMessage>({ type: 'GET_STATS' });
    if (response && isStatsUpdateMessage(response)) {
      setStats(response.data);
    }
  }, []);

  const refreshSessions = useCallback(async () => {
    setSessions(await getRecentSessions(50));
  }, []);

  useEffect(() => {
    void refreshStats();
    void refreshSessions();

    if (!hasRuntime() || !chrome.runtime.onMessage) {
      return;
    }

    const listener = (message: unknown) => {
      if (isStatsUpdateMessage(message)) {
        setStats(message.data);
      }
    };
    chrome.runtime.onMessage.addListener(listener);

    const interval = window.setInterval(() => {
      void refreshStats();
    }, STATS_REFRESH_INTERVAL_MS);

    return () => {
      chrome.runtime.onMessage.removeListener(listener);
      window.clearInterval(interval);
    };
  }, [refreshStats, refreshSessions]);

  useEffect(() => {
    void refreshSessions();
  }, [stats?.lastSession?.endedAt, refreshSessions]);

  const captureEnabled = stats?.captureEnabled ?? true;

  const toggleCapture = useCallback(async () => {
    await sendMessage({ type: 'TOGGLE_CAPTURE', enabled: !captureEnabled });
    await refreshStats();
  }, [captureEnabled, refreshStats]);

  return (
    <div className="w-[400px] h-[500px] bg-zinc-900 text-white flex flex-col">
      {/* Header */}
      <header className="px-4 py-3 border-b border-zinc-700 flex items-center justify-between">
        <h1 className="text-lg font-semibold">Roman Road</h1>
        <button
          onClick={() => void toggleCapture()}
          className={`text-xs font-medium px-2.5 py-1 rounded-full border transition-colors ${
            captureEnabled
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
              : 'border-red-500/40 bg-red-500/10 text-red-400'
          }`}
        >
          {captureEnabled ? 'Capture on' : 'Capture off'}
        </button>
      </header>

      {/* Tab Bar */}
      <nav className="flex border-b border-zinc-700">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex-1 py-2 text-sm font-medium transition-colors ${
              activeTab === tab.id
                ? 'text-blue-400 border-b-2 border-blue-400'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {/* Tab Content */}
      <main className="flex-1 overflow-auto p-4">
        {activeTab === 'live' && <LiveTab stats={stats} />}
        {activeTab === 'sessions' && <SessionsTab sessions={sessions} />}
        {activeTab === 'bigrams' && <BigramsTab sessions={sessions} />}
        {activeTab === 'drills' && (
          <div className="text-zinc-400 text-sm">
            <p>Targeted drills coming soon.</p>
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="px-4 py-2 border-t border-zinc-700 text-xs text-zinc-500">
        Sessions are stored locally in your browser.
      </footer>
    </div>
  );
}
