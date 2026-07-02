import type { TypingMode } from "./wordSources";

export type SessionMode = TypingMode | "system_wide" | "wpm_test" | "google_docs";
export type SessionCaptureSource = "in_app" | "system_wide" | "extension";
export type SessionTextOrigin = "prompted" | "freeform";
export type SessionContextKey =
  | "in_app_prompted"
  | "in_app_freeform"
  | "system_wide_prompted"
  | "system_wide_freeform"
  | "extension_freeform";

export interface SessionContext {
  mode: string;
  captureSource: SessionCaptureSource;
  textOrigin: SessionTextOrigin;
  contextKey: SessionContextKey;
}

export const IN_APP_PROMPTED_CONTEXT: SessionContextKey = "in_app_prompted";
export const IN_APP_FREEFORM_CONTEXT: SessionContextKey = "in_app_freeform";
export const SYSTEM_WIDE_FREEFORM_CONTEXT: SessionContextKey = "system_wide_freeform";
export const EXTENSION_FREEFORM_CONTEXT: SessionContextKey = "extension_freeform";

export function buildSessionContextKey(
  captureSource: SessionCaptureSource,
  textOrigin: SessionTextOrigin
): SessionContextKey {
  return `${captureSource}_${textOrigin}` as SessionContextKey;
}

export function getSessionContext(
  mode: string,
  overrides: Partial<Pick<SessionContext, "captureSource" | "textOrigin">> = {}
): SessionContext {
  const captureSource = overrides.captureSource ?? inferCaptureSource(mode);
  const textOrigin = overrides.textOrigin ?? inferTextOrigin(mode, captureSource);

  return {
    mode,
    captureSource,
    textOrigin,
    contextKey: buildSessionContextKey(captureSource, textOrigin),
  };
}

export function isContextAwareRecord(value: {
  context_key?: string;
}): value is { context_key: SessionContextKey } {
  return typeof value.context_key === "string" && value.context_key.length > 0;
}

function inferCaptureSource(mode: string): SessionCaptureSource {
  if (mode === "system_wide") {
    return "system_wide";
  }
  if (mode === "google_docs") {
    return "extension";
  }

  return "in_app";
}

function inferTextOrigin(
  mode: string,
  captureSource: SessionCaptureSource
): SessionTextOrigin {
  if (captureSource === "system_wide" || captureSource === "extension" || mode === "free") {
    return "freeform";
  }

  return "prompted";
}
