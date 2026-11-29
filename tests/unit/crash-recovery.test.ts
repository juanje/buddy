// tests/unit/crash-recovery.test.ts — FR-REFLECT-05 session persistence + crash recovery.
//
// The live-session path is persisted at create and cleared at every clean
// end, so its presence at boot means the session never reached its end-of-life
// path — whether the crash happened after the shutdown handler asked for a
// reflect, or (the case that reshaped this) before it ran at all: a hard
// kill during an in-flight consolidation left a session with no reflect and
// no recovery, because the old gate required a mark only the graceful path
// could set.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  clearSessionPersistence,
  persistLiveSession,
  recoverStaleSession,
  sessionFileHasUserPrompts,
} from "../../backends/crash-recovery";
import type { SpawnReflectOptions } from "../../backends/reflect-spawn";
import { loadConsolidationState } from "../../shared/consolidation-state";

describe("crash recovery", () => {
  let dir: string;
  const spawns: SpawnReflectOptions[] = [];

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined!;
    spawns.length = 0;
  });

  function tmp(): string {
    dir ??= mkdtempSync(join(tmpdir(), "buddy-crash-"));
    return dir;
  }

  function sessionFile(userMessages: string[]): string {
    const path = join(tmp(), "session.jsonl");
    const lines = [
      JSON.stringify({
        type: "message",
        message: { role: "user", content: [{ type: "text", text: "[System: session-start context — not visible to the user]" }] },
      }),
      ...userMessages.map((text) =>
        JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text }] } }),
      ),
    ];
    writeFileSync(path, lines.join("\n") + "\n");
    return path;
  }

  it("persists the live session path", () => {
    persistLiveSession(tmp(), "/tmp/session-abc.jsonl");
    expect(loadConsolidationState(dir).liveSessionFile).toBe("/tmp/session-abc.jsonl");
  });

  it("recovers a session whose app died before the shutdown path ran", () => {
    // Hard kill: live path persisted, no shutdown ever executed.
    const file = sessionFile(["hello there"]);
    persistLiveSession(tmp(), file);

    const recovered = recoverStaleSession(tmp(), (options) => {
      spawns.push(options);
      return 1;
    });

    expect(recovered).toBe(true);
    expect(spawns).toHaveLength(1);
    expect(spawns[0].mode).toBe("session-end");
    expect(spawns[0].forkedSessionFile).toBe(file);
    expect(loadConsolidationState(dir).liveSessionFile).toBeNull();
  });

  it("clears a killed session with no user messages without spawning a reflect", () => {
    const file = sessionFile([]);
    persistLiveSession(tmp(), file);

    const recovered = recoverStaleSession(tmp(), (options) => {
      spawns.push(options);
      return 1;
    });

    expect(recovered).toBe(false);
    expect(spawns).toHaveLength(0);
    expect(loadConsolidationState(dir).liveSessionFile).toBeNull();
  });

  it("does not recover when no live session is persisted", () => {
    const recovered = recoverStaleSession(tmp(), (options) => {
      spawns.push(options);
      return 1;
    });
    expect(recovered).toBe(false);
    expect(spawns).toHaveLength(0);
  });

  it("sessionFileHasUserPrompts ignores the hidden context-injection message", () => {
    expect(sessionFileHasUserPrompts(sessionFile([]))).toBe(false);
    expect(sessionFileHasUserPrompts(sessionFile(["real message"]))).toBe(true);
    expect(sessionFileHasUserPrompts(join(tmp(), "missing.jsonl"))).toBe(false);
  });

  it("clearSessionPersistence resets the live path", () => {
    persistLiveSession(tmp(), "/tmp/session-old.jsonl");
    clearSessionPersistence(tmp());
    expect(loadConsolidationState(dir).liveSessionFile).toBeNull();
  });
});
