import { getSessionContext, isContextAwareRecord } from "../session-context";
import type {
  SessionCaptureSource,
  SessionContextKey,
  SessionTextOrigin,
} from "../session-context";

// Local IndexedDB storage for typing data
// DB name kept as KeyMaxxDB for backward compatibility with existing user data

const DB_NAME = "KeyMaxxDB";
const DB_VERSION = 2;

interface Session {
  id: string;
  user_id: string;
  started_at: string;
  ended_at: string;
  mode: string;
  capture_source?: SessionCaptureSource;
  text_origin?: SessionTextOrigin;
  context_key?: SessionContextKey;
  wpm: number;
  accuracy: number;
  raw_error_count: number;
  created_at: string;
}

interface BigramScore {
  id?: string;
  user_id: string;
  capture_source?: SessionCaptureSource;
  text_origin?: SessionTextOrigin;
  context_key?: SessionContextKey;
  bigram: string;
  avg_latency_ms: number;
  error_rate: number;
  normalized_score: number;
  sample_count: number;
  last_updated: string;
}

interface LetterScore {
  id?: string;
  user_id: string;
  capture_source?: SessionCaptureSource;
  text_origin?: SessionTextOrigin;
  context_key?: SessionContextKey;
  letter: string;
  avg_latency_ms: number;
  error_rate: number;
  normalized_score: number;
  sample_count: number;
  last_updated: string;
}

interface WordScore {
  id?: string;
  user_id: string;
  capture_source?: SessionCaptureSource;
  text_origin?: SessionTextOrigin;
  context_key?: SessionContextKey;
  word: string;
  avg_latency_ms: number;
  error_rate: number;
  normalized_score: number;
  sample_count: number;
  last_updated: string;
}

interface BigramScoreHistory {
  id: string;
  user_id: string;
  bigram: string;
  normalized_score: number;
  session_id: string | null;
  created_at: string;
}

interface Profile {
  id: string;
  user_id: string;
  total_sessions: number;
  last_active: string;
  typing_archetype: string;
  created_at: string;
  updated_at: string;
}

let db: IDBDatabase | null = null;

function getDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (db) {
      resolve(db);
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      db = request.result;
      resolve(db);
    };

    request.onupgradeneeded = (event) => {
      const database = (event.target as IDBOpenDBRequest).result;
      const transaction = request.transaction;

      if (!database.objectStoreNames.contains("sessions")) {
        const sessionsStore = database.createObjectStore("sessions", { keyPath: "id" });
        sessionsStore.createIndex("user_id", "user_id", { unique: false });
        sessionsStore.createIndex("created_at", "created_at", { unique: false });
      }

      if (transaction) {
        const bigramStore = database.objectStoreNames.contains("bigram_scores")
          ? transaction.objectStore("bigram_scores")
          : database.createObjectStore("bigram_scores", { keyPath: "id", autoIncrement: true });
        if (!bigramStore.indexNames.contains("user_id")) {
          bigramStore.createIndex("user_id", "user_id", { unique: false });
        }
        if (bigramStore.indexNames.contains("user_id_bigram")) {
          bigramStore.deleteIndex("user_id_bigram");
        }
        if (!bigramStore.indexNames.contains("user_id_context_bigram")) {
          bigramStore.createIndex("user_id_context_bigram", ["user_id", "context_key", "bigram"], { unique: true });
        }
      }

      if (transaction) {
        const letterStore = database.objectStoreNames.contains("letter_scores")
          ? transaction.objectStore("letter_scores")
          : database.createObjectStore("letter_scores", { keyPath: "id", autoIncrement: true });
        if (!letterStore.indexNames.contains("user_id")) {
          letterStore.createIndex("user_id", "user_id", { unique: false });
        }
        if (letterStore.indexNames.contains("user_id_letter")) {
          letterStore.deleteIndex("user_id_letter");
        }
        if (!letterStore.indexNames.contains("user_id_context_letter")) {
          letterStore.createIndex("user_id_context_letter", ["user_id", "context_key", "letter"], { unique: true });
        }
      }

      if (transaction) {
        const wordStore = database.objectStoreNames.contains("word_scores")
          ? transaction.objectStore("word_scores")
          : database.createObjectStore("word_scores", { keyPath: "id", autoIncrement: true });
        if (!wordStore.indexNames.contains("user_id")) {
          wordStore.createIndex("user_id", "user_id", { unique: false });
        }
        if (wordStore.indexNames.contains("user_id_word")) {
          wordStore.deleteIndex("user_id_word");
        }
        if (!wordStore.indexNames.contains("user_id_context_word")) {
          wordStore.createIndex("user_id_context_word", ["user_id", "context_key", "word"], { unique: true });
        }
      }

      if (!database.objectStoreNames.contains("bigram_score_history")) {
        const historyStore = database.createObjectStore("bigram_score_history", { keyPath: "id", autoIncrement: true });
        historyStore.createIndex("user_id", "user_id", { unique: false });
        historyStore.createIndex("session_id", "session_id", { unique: false });
      }

      if (!database.objectStoreNames.contains("profiles")) {
        const profilesStore = database.createObjectStore("profiles", { keyPath: "id" });
        profilesStore.createIndex("user_id", "user_id", { unique: true });
      }
    };
  });
}

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

function resolveSessionRecordContext(session: Pick<Session, "mode"> & Partial<Pick<Session, "capture_source" | "text_origin">>) {
  return getSessionContext(session.mode, {
    captureSource: session.capture_source,
    textOrigin: session.text_origin,
  });
}

function filterScoreRecordsByContext<T extends { context_key?: string }>(
  records: T[],
  contextKey?: SessionContextKey
): T[] {
  const contextAwareRecords = records.filter(isContextAwareRecord);

  if (contextAwareRecords.length > 0) {
    return contextKey
      ? contextAwareRecords.filter((record) => record.context_key === contextKey)
      : contextAwareRecords;
  }

  return contextKey ? [] : records;
}

// Session operations
export async function insertSession(data: {
  userId: string;
  startedAt: Date;
  endedAt: Date;
  mode: string;
  captureSource: SessionCaptureSource;
  textOrigin: SessionTextOrigin;
  contextKey: SessionContextKey;
  wpm: number;
  accuracy: number;
  rawErrorCount: number;
}): Promise<string | null> {
  try {
    const minValidTimestamp = new Date("2020-01-01").getTime();
    const startedAtTimestamp = data.startedAt.getTime();
    const endedAtTimestamp = data.endedAt.getTime();

    if (isNaN(startedAtTimestamp) || startedAtTimestamp < minValidTimestamp) {
      console.error("Invalid startedAt date:", data.startedAt);
      data.startedAt = new Date();
    }
    if (isNaN(endedAtTimestamp) || endedAtTimestamp < minValidTimestamp) {
      console.error("Invalid endedAt date:", data.endedAt);
      data.endedAt = new Date();
    }

    const database = await getDB();
    const session: Session = {
      id: generateId(),
      user_id: data.userId,
      started_at: data.startedAt.toISOString(),
      ended_at: data.endedAt.toISOString(),
      mode: data.mode,
      capture_source: data.captureSource,
      text_origin: data.textOrigin,
      context_key: data.contextKey,
      wpm: data.wpm,
      accuracy: data.accuracy,
      raw_error_count: data.rawErrorCount,
      created_at: new Date().toISOString(),
    };

    return new Promise((resolve, reject) => {
      const request = database.transaction("sessions", "readwrite")
        .objectStore("sessions")
        .add(session);

      request.onsuccess = () => resolve(session.id);
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to insert session:", error);
    return null;
  }
}

export async function getRecentSessions(userId: string, limit: number = 20): Promise<Array<{
  id: string;
  started_at: string;
  wpm: number;
  mode: string;
  capture_source: SessionCaptureSource;
  text_origin: SessionTextOrigin;
  context_key: SessionContextKey;
}>> {
  try {
    const database = await getDB();
    return new Promise((resolve, reject) => {
      const index = database.transaction("sessions", "readonly")
        .objectStore("sessions")
        .index("user_id");

      const request = index.getAll(IDBKeyRange.only(userId));

      request.onsuccess = () => {
        const minValidTimestamp = new Date("2020-01-01").getTime();

        const sessions = request.result
          .filter((s) => {
            const timestamp = new Date(s.started_at).getTime();
            return !isNaN(timestamp) && timestamp > minValidTimestamp;
          })
          .sort((a, b) => new Date(a.started_at).getTime() - new Date(b.started_at).getTime())
          .slice(0, limit)
          .map((s) => {
            const context = resolveSessionRecordContext(s);

            return {
              id: s.id,
              started_at: s.started_at,
              wpm: Number(s.wpm) || 0,
              mode: s.mode,
              capture_source: context.captureSource,
              text_origin: context.textOrigin,
              context_key: context.contextKey,
            };
          });

        resolve(sessions);
      };
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to fetch recent sessions:", error);
    return [];
  }
}

export async function getSessionCount(userId: string): Promise<number> {
  try {
    const database = await getDB();
    return new Promise((resolve, reject) => {
      const index = database.transaction("sessions", "readonly")
        .objectStore("sessions")
        .index("user_id");

      const request = index.count(IDBKeyRange.only(userId));

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to get session count:", error);
    return 0;
  }
}

export async function updateSessionWpm(sessionId: string, wpm: number): Promise<void> {
  try {
    const normalizedWpm = Number.isFinite(wpm) ? Math.max(0, Math.round(wpm)) : 0;
    const database = await getDB();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("sessions", "readwrite");
      const store = transaction.objectStore("sessions");
      const request = store.get(sessionId);

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error(`Session ${sessionId} was not updated`));

      request.onsuccess = () => {
        const session = request.result as Session | undefined;
        if (!session) {
          reject(new Error(`Session ${sessionId} not found`));
          transaction.abort();
          return;
        }

        const putRequest = store.put({
          ...session,
          wpm: normalizedWpm,
        });
        putRequest.onerror = () => reject(putRequest.error);
      };
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to update session WPM:", error);
    throw error;
  }
}

// Bigram score operations
export async function upsertBigramScores(scores: Array<{
  userId: string;
  item: string;
  captureSource: SessionCaptureSource;
  textOrigin: SessionTextOrigin;
  contextKey: SessionContextKey;
  avgLatencyMs: number;
  errorRate: number;
  normalizedScore: number;
  sampleCount: number;
}>): Promise<void> {
  try {
    const database = await getDB();
    const store = database.transaction("bigram_scores", "readwrite").objectStore("bigram_scores");
    const index = store.index("user_id_context_bigram");

    for (const score of scores) {
      const existing = await new Promise<BigramScore | undefined>((resolve, reject) => {
        const request = index.get([score.userId, score.contextKey, score.item]);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      const data: BigramScore = {
        user_id: score.userId,
        capture_source: score.captureSource,
        text_origin: score.textOrigin,
        context_key: score.contextKey,
        bigram: score.item,
        avg_latency_ms: score.avgLatencyMs,
        error_rate: score.errorRate,
        normalized_score: score.normalizedScore,
        sample_count: score.sampleCount,
        last_updated: new Date().toISOString(),
      };

      if (existing?.id) {
        data.id = existing.id;
      }

      await new Promise<void>((resolve, reject) => {
        const request = store.put(data);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    }
  } catch (error) {
    console.error("Failed to upsert bigram scores:", error);
  }
}

export async function getWeakestBigrams(userId: string, limit: number = 3, contextKey?: SessionContextKey): Promise<Array<{ bigram: string; normalized_score: number }>> {
  try {
    const database = await getDB();
    return new Promise((resolve, reject) => {
      const index = database.transaction("bigram_scores", "readonly")
        .objectStore("bigram_scores")
        .index("user_id");

      const request = index.getAll(IDBKeyRange.only(userId));

      request.onsuccess = () => {
        const scores = filterScoreRecordsByContext(request.result, contextKey)
          .sort((a, b) => a.normalized_score - b.normalized_score)
          .slice(0, limit)
          .map((s) => ({ bigram: s.bigram, normalized_score: s.normalized_score }));
        resolve(scores);
      };
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to fetch weakest bigrams:", error);
    return [];
  }
}

export async function getWeakestBigramsForTable(userId: string, limit: number = 10, contextKey?: SessionContextKey): Promise<Array<{
  bigram: string;
  avg_latency_ms: number;
  normalized_score: number;
  sample_count: number;
}>> {
  try {
    const database = await getDB();
    return new Promise((resolve, reject) => {
      const index = database.transaction("bigram_scores", "readonly")
        .objectStore("bigram_scores")
        .index("user_id");

      const request = index.getAll(IDBKeyRange.only(userId));

      request.onsuccess = () => {
        const scores = filterScoreRecordsByContext(request.result, contextKey)
          .sort((a, b) => a.normalized_score - b.normalized_score)
          .slice(0, limit)
          .map((s) => ({
            bigram: s.bigram,
            avg_latency_ms: s.avg_latency_ms,
            normalized_score: s.normalized_score,
            sample_count: s.sample_count,
          }));
        resolve(scores);
      };
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to fetch weakest bigrams for table:", error);
    return [];
  }
}

export async function getStrongestBigramsForTable(userId: string, limit: number = 10, contextKey?: SessionContextKey): Promise<Array<{
  bigram: string;
  avg_latency_ms: number;
  normalized_score: number;
  sample_count: number;
}>> {
  try {
    const database = await getDB();
    return new Promise((resolve, reject) => {
      const index = database.transaction("bigram_scores", "readonly")
        .objectStore("bigram_scores")
        .index("user_id");

      const request = index.getAll(IDBKeyRange.only(userId));

      request.onsuccess = () => {
        const scores = filterScoreRecordsByContext(request.result, contextKey)
          .sort((a, b) => b.normalized_score - a.normalized_score)
          .slice(0, limit)
          .map((s) => ({
            bigram: s.bigram,
            avg_latency_ms: s.avg_latency_ms,
            normalized_score: s.normalized_score,
            sample_count: s.sample_count,
          }));
        resolve(scores);
      };
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to fetch strongest bigrams for table:", error);
    return [];
  }
}

// Letter score operations
export async function upsertLetterScores(scores: Array<{
  userId: string;
  item: string;
  captureSource: SessionCaptureSource;
  textOrigin: SessionTextOrigin;
  contextKey: SessionContextKey;
  avgLatencyMs: number;
  errorRate: number;
  normalizedScore: number;
  sampleCount: number;
}>): Promise<void> {
  try {
    const database = await getDB();
    const store = database.transaction("letter_scores", "readwrite").objectStore("letter_scores");
    const index = store.index("user_id_context_letter");

    for (const score of scores) {
      const existing = await new Promise<LetterScore | undefined>((resolve, reject) => {
        const request = index.get([score.userId, score.contextKey, score.item]);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      const data: LetterScore = {
        user_id: score.userId,
        capture_source: score.captureSource,
        text_origin: score.textOrigin,
        context_key: score.contextKey,
        letter: score.item,
        avg_latency_ms: score.avgLatencyMs,
        error_rate: score.errorRate,
        normalized_score: score.normalizedScore,
        sample_count: score.sampleCount,
        last_updated: new Date().toISOString(),
      };

      if (existing?.id) {
        data.id = existing.id;
      }

      await new Promise<void>((resolve, reject) => {
        const request = store.put(data);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    }
  } catch (error) {
    console.error("Failed to upsert letter scores:", error);
  }
}

export async function getLetterScores(userId: string): Promise<Array<{
  letter: string;
  avg_latency_ms: number;
  error_rate: number;
  normalized_score: number;
  sample_count: number;
  last_updated: string;
}>> {
  try {
    const database = await getDB();
    return new Promise((resolve, reject) => {
      const index = database.transaction("letter_scores", "readonly")
        .objectStore("letter_scores")
        .index("user_id");

      const request = index.getAll(IDBKeyRange.only(userId));

      request.onsuccess = () => {
        const scores = filterScoreRecordsByContext(request.result).map((s) => ({
          letter: s.letter,
          avg_latency_ms: s.avg_latency_ms,
          error_rate: s.error_rate,
          normalized_score: s.normalized_score,
          sample_count: s.sample_count,
          last_updated: s.last_updated,
        }));
        resolve(scores);
      };
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to fetch letter scores:", error);
    return [];
  }
}

// Word score operations
export async function upsertWordScores(scores: Array<{
  userId: string;
  item: string;
  captureSource: SessionCaptureSource;
  textOrigin: SessionTextOrigin;
  contextKey: SessionContextKey;
  avgLatencyMs: number;
  errorRate: number;
  normalizedScore: number;
  sampleCount: number;
}>): Promise<void> {
  try {
    const database = await getDB();
    const store = database.transaction("word_scores", "readwrite").objectStore("word_scores");
    const index = store.index("user_id_context_word");

    for (const score of scores) {
      const existing = await new Promise<WordScore | undefined>((resolve, reject) => {
        const request = index.get([score.userId, score.contextKey, score.item]);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      const data: WordScore = {
        user_id: score.userId,
        capture_source: score.captureSource,
        text_origin: score.textOrigin,
        context_key: score.contextKey,
        word: score.item,
        avg_latency_ms: score.avgLatencyMs,
        error_rate: score.errorRate,
        normalized_score: score.normalizedScore,
        sample_count: score.sampleCount,
        last_updated: new Date().toISOString(),
      };

      if (existing?.id) {
        data.id = existing.id;
      }

      await new Promise<void>((resolve, reject) => {
        const request = store.put(data);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    }
  } catch (error) {
    console.error("Failed to upsert word scores:", error);
  }
}

export async function getWeakestWords(userId: string, limit: number = 3, contextKey?: SessionContextKey): Promise<Array<{ word: string; normalized_score: number }>> {
  try {
    const database = await getDB();
    return new Promise((resolve, reject) => {
      const index = database.transaction("word_scores", "readonly")
        .objectStore("word_scores")
        .index("user_id");

      const request = index.getAll(IDBKeyRange.only(userId));

      request.onsuccess = () => {
        const scores = filterScoreRecordsByContext(request.result, contextKey)
          .sort((a, b) => a.normalized_score - b.normalized_score)
          .slice(0, limit)
          .map((s) => ({ word: s.word, normalized_score: s.normalized_score }));
        resolve(scores);
      };
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to fetch weakest words:", error);
    return [];
  }
}

export async function getWeakestWordsForTable(userId: string, limit: number = 10, contextKey?: SessionContextKey): Promise<Array<{
  word: string;
  avg_latency_ms: number;
  error_rate: number;
  normalized_score: number;
  sample_count: number;
}>> {
  try {
    const database = await getDB();
    return new Promise((resolve, reject) => {
      const index = database.transaction("word_scores", "readonly")
        .objectStore("word_scores")
        .index("user_id");

      const request = index.getAll(IDBKeyRange.only(userId));

      request.onsuccess = () => {
        const scores = filterScoreRecordsByContext(request.result, contextKey)
          .sort((a, b) => a.normalized_score - b.normalized_score)
          .slice(0, limit)
          .map((s) => ({
            word: s.word,
            avg_latency_ms: s.avg_latency_ms,
            error_rate: s.error_rate,
            normalized_score: s.normalized_score,
            sample_count: s.sample_count,
          }));
        resolve(scores);
      };
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to fetch weakest words for table:", error);
    return [];
  }
}

// Bigram score history operations
export async function insertBigramScoreHistory(
  userId: string,
  bigram: string,
  normalizedScore: number,
  sessionId: string | null
): Promise<void> {
  try {
    const database = await getDB();
    const history: BigramScoreHistory = {
      id: generateId(),
      user_id: userId,
      bigram,
      normalized_score: normalizedScore,
      session_id: sessionId,
      created_at: new Date().toISOString(),
    };

    await new Promise<void>((resolve, reject) => {
      const request = database.transaction("bigram_score_history", "readwrite")
        .objectStore("bigram_score_history")
        .add(history);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to insert bigram score history:", error);
  }
}

export async function getPreviousBigramScores(
  userId: string,
  currentSessionId: string | null
): Promise<Record<string, number>> {
  try {
    const database = await getDB();

    const sessions = await new Promise<Session[]>((resolve, reject) => {
      const index = database.transaction("sessions", "readonly")
        .objectStore("sessions")
        .index("user_id");
      const request = index.getAll(IDBKeyRange.only(userId));
      request.onsuccess = () => {
        const sorted = request.result.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        resolve(sorted);
      };
      request.onerror = () => reject(request.error);
    });

    const currentSession = sessions.find((session) => session.id === currentSessionId);
    const currentContextKey = currentSession
      ? resolveSessionRecordContext(currentSession).contextKey
      : null;

    const comparableSessions = sessions.filter((session) => {
      if (session.id === currentSessionId) {
        return false;
      }

      if (!currentContextKey) {
        return true;
      }

      return resolveSessionRecordContext(session).contextKey === currentContextKey;
    });

    if (comparableSessions.length === 0) {
      return {};
    }

    const previousSessionId = comparableSessions[0].id;
    const history = await new Promise<BigramScoreHistory[]>((resolve, reject) => {
      const index = database.transaction("bigram_score_history", "readonly")
        .objectStore("bigram_score_history")
        .index("session_id");
      const request = index.getAll(IDBKeyRange.only(previousSessionId));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    const scores: Record<string, number> = {};
    for (const record of history) {
      scores[record.bigram] = record.normalized_score;
    }

    return scores;
  } catch (error) {
    console.error("Failed to fetch previous bigram scores:", error);
    return {};
  }
}

// Profile operations
export async function getProfile(userId: string): Promise<Profile | null> {
  try {
    const database = await getDB();
    return new Promise((resolve, reject) => {
      const index = database.transaction("profiles", "readonly")
        .objectStore("profiles")
        .index("user_id");
      const request = index.get(userId);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to fetch profile:", error);
    return null;
  }
}

export async function upsertProfile(data: {
  userId: string;
  totalSessions: number;
  typingArchetype: string;
}): Promise<void> {
  try {
    const database = await getDB();
    const store = database.transaction("profiles", "readwrite").objectStore("profiles");
    const index = store.index("user_id");

    const existing = await new Promise<Profile | undefined>((resolve, reject) => {
      const request = index.get(data.userId);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    const profile: Profile = {
      id: existing?.id || generateId(),
      user_id: data.userId,
      total_sessions: data.totalSessions,
      last_active: new Date().toISOString(),
      typing_archetype: data.typingArchetype,
      created_at: existing?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    await new Promise<void>((resolve, reject) => {
      const request = store.put(profile);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error("Failed to upsert profile:", error);
  }
}

export async function computeTypingArchetype(userId: string): Promise<string> {
  try {
    const database = await getDB();
    const bigramScores = await new Promise<BigramScore[]>((resolve, reject) => {
      const index = database.transaction("bigram_scores", "readonly")
        .objectStore("bigram_scores")
        .index("user_id");
      const request = index.getAll(IDBKeyRange.only(userId));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    if (!bigramScores || bigramScores.length === 0) {
      return "balanced";
    }

    const avgSpeedScore = bigramScores.reduce((sum, score) => sum + (score.normalized_score || 0), 0) / bigramScores.length;
    const avgAccuracyScore = bigramScores.reduce((sum, score) => sum + (1 - (score.error_rate || 0)), 0) / bigramScores.length;
    const diff = Math.abs(avgSpeedScore - avgAccuracyScore);
    const threshold = Math.max(avgSpeedScore, avgAccuracyScore) * 0.1;

    if (diff <= threshold) {
      return "balanced";
    }
    if (avgSpeedScore > avgAccuracyScore) {
      return "speed-focused";
    }
    return "accuracy-focused";
  } catch (error) {
    console.error("Failed to compute typing archetype:", error);
    return "balanced";
  }
}

// Helper to get a local user ID - uses chrome.storage.local for extension context
export async function getLocalUserId(): Promise<string> {
  // In extension context, use chrome.storage.local
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get(["keymaxx_user_id"], (result) => {
        if (result.keymaxx_user_id) {
          resolve(result.keymaxx_user_id);
        } else {
          const userId = generateId();
          chrome.storage.local.set({ keymaxx_user_id: userId });
          resolve(userId);
        }
      });
    });
  }
  
  // Fallback to localStorage for non-extension contexts
  let userId = localStorage.getItem("keymaxx_user_id");
  if (!userId) {
    userId = generateId();
    localStorage.setItem("keymaxx_user_id", userId);
  }
  return userId;
}

// Clear ALL data from all stores
export async function clearAllData(): Promise<void> {
  try {
    const database = await getDB();
    const storeNames = ["sessions", "bigram_scores", "letter_scores", "word_scores", "bigram_score_history", "profiles"];

    for (const storeName of storeNames) {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(storeName, "readwrite");
        const store = transaction.objectStore(storeName);
        const request = store.clear();
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    }

    // Clear user ID from storage
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      await chrome.storage.local.remove(["keymaxx_user_id"]);
    } else {
      localStorage.removeItem("keymaxx_user_id");
    }
    
    console.log("All data cleared successfully");
  } catch (error) {
    console.error("Failed to clear all data:", error);
    throw error;
  }
}

// Delete a single session by ID
export async function deleteSession(sessionId: string): Promise<void> {
  try {
    const database = await getDB();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(["sessions", "bigram_score_history"], "readwrite");
      const sessionsStore = transaction.objectStore("sessions");
      const historyStore = transaction.objectStore("bigram_score_history");
      const historyIndex = historyStore.index("session_id");

      transaction.oncomplete = () => {
        console.log(`Deleted session ${sessionId}`);
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);

      const historyRequest = historyIndex.getAllKeys(IDBKeyRange.only(sessionId));
      historyRequest.onsuccess = () => {
        for (const historyKey of historyRequest.result) {
          historyStore.delete(historyKey);
        }
        sessionsStore.delete(sessionId);
      };
      historyRequest.onerror = () => reject(historyRequest.error);
    });
  } catch (error) {
    console.error("Failed to delete session:", error);
    throw error;
  }
}

// Export data as JSON for backup
export async function exportAllData(userId: string): Promise<{
  sessions: unknown[];
  bigramScores: unknown[];
  letterScores: unknown[];
  wordScores: unknown[];
  bigramHistory: unknown[];
  profile: unknown | null;
}> {
  try {
    const database = await getDB();
    
    const sessions = await new Promise<Session[]>((resolve, reject) => {
      const index = database.transaction("sessions", "readonly")
        .objectStore("sessions")
        .index("user_id");
      const request = index.getAll(IDBKeyRange.only(userId));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    const bigramScores = await new Promise<BigramScore[]>((resolve, reject) => {
      const index = database.transaction("bigram_scores", "readonly")
        .objectStore("bigram_scores")
        .index("user_id");
      const request = index.getAll(IDBKeyRange.only(userId));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    const letterScores = await new Promise<LetterScore[]>((resolve, reject) => {
      const index = database.transaction("letter_scores", "readonly")
        .objectStore("letter_scores")
        .index("user_id");
      const request = index.getAll(IDBKeyRange.only(userId));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    const wordScores = await new Promise<WordScore[]>((resolve, reject) => {
      const index = database.transaction("word_scores", "readonly")
        .objectStore("word_scores")
        .index("user_id");
      const request = index.getAll(IDBKeyRange.only(userId));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    const bigramHistory = await new Promise<BigramScoreHistory[]>((resolve, reject) => {
      const index = database.transaction("bigram_score_history", "readonly")
        .objectStore("bigram_score_history")
        .index("user_id");
      const request = index.getAll(IDBKeyRange.only(userId));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    const profile = await getProfile(userId);

    return {
      sessions,
      bigramScores,
      letterScores,
      wordScores,
      bigramHistory,
      profile,
    };
  } catch (error) {
    console.error("Failed to export data:", error);
    throw error;
  }
}
