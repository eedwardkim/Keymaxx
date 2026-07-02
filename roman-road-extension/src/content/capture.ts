// Roman Road - Content Script for Google Docs
// Captures keystroke timing on docs.google.com and streams it to the
// background service worker. A session starts after a short warm-up of
// continuous typing and ends after a few seconds of inactivity.

import type {
  CaptureStatusMessage,
  KeystrokeEventType,
  KeystrokeMessage,
  Message,
  SessionEndMessage,
  SessionStartMessage,
} from '../shared/messages';
import { isToggleCaptureMessage } from '../shared/messages';
import { getCaptureSettings, onCaptureSettingsChanged } from '../shared/storage';

const WARMUP_DURATION_MS = 5000;
const WARMUP_GAP_MS = 3000;
const INACTIVITY_END_MS = 5000;
const VALID_HOSTNAME = 'docs.google.com';
const INITIALIZED_KEY = '__romanRoadCaptureInitialized__';
// Google Docs receives keyboard input inside a hidden same-origin iframe
// rather than on the top document, so listeners must be attached there too.
const DOCS_EDITOR_IFRAME_SELECTOR = 'iframe.docs-texteventtarget-iframe';
const IFRAME_SCAN_INTERVAL_MS = 1500;

type RomanRoadWindow = Window &
  typeof globalThis & {
    [INITIALIZED_KEY]?: boolean;
  };

interface BufferedKeyEvent {
  key: string;
  event: KeystrokeEventType;
  ts: number;
}

const romanRoadWindow = window as RomanRoadWindow;

function isRuntimeAvailable(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.sendMessage);
}

function nowMs(): number {
  return Date.now();
}

function normalizeKey(event: KeyboardEvent): string | null {
  if (event.key === ' ') return ' ';
  if (event.key === 'Spacebar') return ' ';
  if (event.key === 'Backspace') return 'Backspace';
  if (event.key.length === 1 && event.key >= ' ') return event.key;
  return null;
}

function isPasswordField(target: EventTarget | null): boolean {
  if (!target) return false;

  if (target instanceof HTMLInputElement) {
    return target.type.toLowerCase() === 'password';
  }

  if (!(target instanceof Element)) {
    return false;
  }

  const closestInput = target.closest('input');
  return closestInput instanceof HTMLInputElement
    ? closestInput.type.toLowerCase() === 'password'
    : false;
}

function sendMessage(message: Message): void {
  if (!isRuntimeAvailable()) return;

  try {
    chrome.runtime.sendMessage(message, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    return;
  }
}

class CaptureState {
  private enabled = true;
  private active = false;
  private warmupFirstTs: number | null = null;
  private lastWarmupKeydownTs: number | null = null;
  private lastActiveKeydownTs: number | null = null;
  private warmupBuffer: BufferedKeyEvent[] = [];
  private inactivityTimer: number | null = null;

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;

    this.enabled = enabled;
    this.sendStatus();

    if (!enabled) {
      this.finishActiveSession(nowMs());
      this.resetWarmup();
    }
  }

  initialize(enabled: boolean): void {
    this.enabled = enabled;
    this.sendStatus();
  }

  handleKeyboardEvent(event: KeyboardEvent, eventType: KeystrokeEventType): void {
    if (!this.enabled) return;
    if (isPasswordField(event.target)) return;

    const key = normalizeKey(event);
    if (key === null) return;

    const keyEvent: BufferedKeyEvent = {
      key,
      event: eventType,
      ts: nowMs(),
    };

    if (this.active) {
      this.recordActiveEvent(keyEvent);
      return;
    }

    if (eventType !== 'keydown') return;

    this.recordWarmupEvent(keyEvent);
  }

  handlePageExit(): void {
    if (!this.active) return;
    this.finishActiveSession(nowMs());
  }

  private recordWarmupEvent(event: BufferedKeyEvent): void {
    if (
      this.lastWarmupKeydownTs !== null &&
      event.ts - this.lastWarmupKeydownTs > WARMUP_GAP_MS
    ) {
      this.resetWarmup();
    }

    if (this.warmupFirstTs === null) {
      this.warmupFirstTs = event.ts;
    }

    this.lastWarmupKeydownTs = event.ts;
    this.warmupBuffer.push(event);

    if (event.ts - this.warmupFirstTs >= WARMUP_DURATION_MS) {
      this.startSession();
    }
  }

  private startSession(): void {
    if (this.warmupFirstTs === null) return;

    this.active = true;
    this.lastActiveKeydownTs = this.lastWarmupKeydownTs;

    const startMessage: SessionStartMessage = {
      type: 'SESSION_START',
      ts: this.warmupFirstTs,
    };

    sendMessage(startMessage);

    for (const event of this.warmupBuffer) {
      this.sendKeystroke(event);
    }

    this.resetWarmup();
    this.scheduleInactivityTimer();
  }

  private recordActiveEvent(event: BufferedKeyEvent): void {
    if (event.event === 'keydown') {
      this.lastActiveKeydownTs = event.ts;
      this.scheduleInactivityTimer();
    }

    this.sendKeystroke(event);
  }

  private finishActiveSession(ts: number): void {
    if (!this.active) return;

    const endMessage: SessionEndMessage = {
      type: 'SESSION_END',
      ts,
    };

    sendMessage(endMessage);
    this.resetActiveSession();
  }

  private scheduleInactivityTimer(): void {
    this.clearInactivityTimer();

    this.inactivityTimer = window.setTimeout(() => {
      if (!this.active || this.lastActiveKeydownTs === null) return;

      const elapsed = nowMs() - this.lastActiveKeydownTs;
      if (elapsed >= INACTIVITY_END_MS) {
        this.finishActiveSession(nowMs());
        return;
      }

      this.scheduleInactivityTimer();
    }, INACTIVITY_END_MS);
  }

  private clearInactivityTimer(): void {
    if (this.inactivityTimer === null) return;

    window.clearTimeout(this.inactivityTimer);
    this.inactivityTimer = null;
  }

  private resetWarmup(): void {
    this.warmupFirstTs = null;
    this.lastWarmupKeydownTs = null;
    this.warmupBuffer = [];
  }

  private resetActiveSession(): void {
    this.active = false;
    this.lastActiveKeydownTs = null;
    this.clearInactivityTimer();
  }

  private sendKeystroke(event: BufferedKeyEvent): void {
    const message: KeystrokeMessage = {
      type: 'KEYSTROKE',
      key: event.key,
      event: event.event,
      ts: event.ts,
    };

    sendMessage(message);
  }

  private sendStatus(): void {
    const message: CaptureStatusMessage = {
      type: 'CAPTURE_STATUS',
      enabled: this.enabled,
    };

    sendMessage(message);
  }
}

function attachToDocument(doc: Document, captureState: CaptureState): void {
  doc.addEventListener(
    'keydown',
    (event) => captureState.handleKeyboardEvent(event, 'keydown'),
    true
  );
  doc.addEventListener(
    'keyup',
    (event) => captureState.handleKeyboardEvent(event, 'keyup'),
    true
  );
}

function watchDocsEditorIframe(captureState: CaptureState): void {
  const attachedDocuments = new WeakSet<Document>();

  const tryAttach = () => {
    const iframe = document.querySelector<HTMLIFrameElement>(
      DOCS_EDITOR_IFRAME_SELECTOR
    );
    if (!iframe) return;

    let doc: Document | null = null;
    try {
      doc = iframe.contentDocument;
    } catch {
      return;
    }

    if (!doc || attachedDocuments.has(doc)) return;

    attachedDocuments.add(doc);
    attachToDocument(doc, captureState);
  };

  tryAttach();
  // The editor iframe can appear (and be replaced) after load, so keep scanning.
  window.setInterval(tryAttach, IFRAME_SCAN_INTERVAL_MS);
}

async function main(): Promise<void> {
  if (romanRoadWindow[INITIALIZED_KEY]) return;
  if (window.location.hostname !== VALID_HOSTNAME) return;

  romanRoadWindow[INITIALIZED_KEY] = true;

  console.log('[Roman Road] Content script loaded on Google Docs');

  const captureState = new CaptureState();
  const settings = await getCaptureSettings();
  captureState.initialize(settings.enabled);

  attachToDocument(document, captureState);
  watchDocsEditorIframe(captureState);

  const removeSettingsListener = onCaptureSettingsChanged((nextSettings) => {
    captureState.setEnabled(nextSettings.enabled);
  });

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!isToggleCaptureMessage(message)) return false;

      captureState.setEnabled(message.enabled);
      sendResponse({ ok: true });
      return false;
    });
  }

  window.addEventListener('pagehide', () => {
    captureState.handlePageExit();
    removeSettingsListener();
  });
}

void main();
