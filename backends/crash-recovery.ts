// backends/crash-recovery.ts — session persistence for reflect.
//
// A session's live file path is persisted at create and cleared at every
// clean end (with or without a reflect). Its presence at boot therefore means
// one thing only: the previous session never reached its end-of-life path.
// That covers the crash window after the shutdown handler asked for a
// reflect, and — the case that motivated this — a hard kill before the
// handler ran at all: a killed dev process left a session with no reflect and
// no recovery, because recovery used to require a "reflectPending" mark only
// the graceful path could set.

import { readFileSync } from "node:fs";

import { toIsoDay } from "../shared/dates";
import { formatLocalTime } from "../shared/dates";
import { loadConsolidationState, saveConsolidationState } from "../shared/consolidation-state";
import type { SpawnReflectFn, SpawnReflectOptions } from "./reflect-spawn";

/** Persist live session path at session create (zero LLM cost). */
export function persistLiveSession(rootDir: string, sessionFile: string): void {
  const state = loadConsolidationState(rootDir);
  state.liveSessionFile = sessionFile || null;
  saveConsolidationState(rootDir, state);
}

/** Clear persistence fields after reflect completes or recovery spawn. */
export function clearSessionPersistence(rootDir: string): void {
  const state = loadConsolidationState(rootDir);
  state.liveSessionFile = null;
  saveConsolidationState(rootDir, state);
}

/**
 * Whether the session file holds at least one real user message. The
 * session-start context injection (a hidden first user message starting with
 * "[System:") does not count — a session killed before the user ever typed
 * has nothing to reflect, and recovery should clear it silently instead of
 * spawning a reflect child that fails on empty output.
 */
export function sessionFileHasUserPrompts(sessionFile: string): boolean {
  let raw: string;
  try {
    raw = readFileSync(sessionFile, "utf8");
  } catch {
    return false;
  }
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as { type?: string; message?: { role?: string; content?: unknown } };
      if (entry.type !== "message" || entry.message?.role !== "user") continue;
      const content = entry.message.content;
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content.map((b) => (typeof b === "object" && b !== null && "text" in b ? String((b as { text?: string }).text ?? "") : "")).join("")
            : "";
      if (text.trim() && !text.startsWith("[System:")) return true;
    } catch {
      // Not JSON — not a message line.
    }
  }
  return false;
}

/**
 * On boot: if the previous session never reached its end (crash or hard kill
 * anywhere between create and the clean-end cleanup), fork it and spawn a
 * session-end reflect before creating a new live session. Sessions without
 * real user prompts are cleared without spawning.
 */
export function recoverStaleSession(rootDir: string, spawnReflect: SpawnReflectFn): boolean {
  const state = loadConsolidationState(rootDir);
  if (!state.liveSessionFile) return false;

  const sessionFile = state.liveSessionFile;
  if (!sessionFileHasUserPrompts(sessionFile)) {
    clearSessionPersistence(rootDir);
    return false;
  }

  const now = new Date();
  spawnReflect({
    rootDir,
    forkedSessionFile: sessionFile,
    mode: "session-end",
    sessionId: "recovered",
    sessionDate: toIsoDay(now),
    sessionStart: "??:??",
    sessionEnd: formatLocalTime(now.toISOString()),
  });

  clearSessionPersistence(rootDir);
  return true;
}

export type { SpawnReflectOptions };
