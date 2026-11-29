// tests/steps/session-persistence.steps.ts — FR-REFLECT-05 BDD steps.

import { After, Given, Then, When } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createBuddyInstance, defaultTemplatesDir } from "../../backends/create-buddy";
import {
  clearSessionPersistence,
  persistLiveSession,
  recoverStaleSession,
} from "../../backends/crash-recovery";
import { SessionLifecycle } from "../../backends/session-lifecycle";
import type { SpawnReflectOptions } from "../../backends/reflect-spawn";
import type { SetupConfig } from "../../shared/api";
import { loadConsolidationState } from "../../shared/consolidation-state";
import type { BuddyWorld } from "../support/world";

interface SessionPersistenceWorld extends BuddyWorld {
  persistTmpDir?: string;
  buddyDir?: string;
  lifecycle?: SessionLifecycle;
  recoverySpawns?: SpawnReflectOptions[];
  /** Feature-file session name -> real path on disk (killed-session Givens). */
  sessionFileByName?: Map<string, string>;
}

After(function (this: SessionPersistenceWorld) {
  if (this.persistTmpDir) rmSync(this.persistTmpDir, { recursive: true, force: true });
});

Given("an initialized buddy git repository for session persistence", async function (this: SessionPersistenceWorld) {
  this.persistTmpDir = mkdtempSync(join(tmpdir(), "buddy-persist-"));
  this.buddyDir = join(this.persistTmpDir, "buddy");
  const config: SetupConfig = {
    rootDir: this.buddyDir,
    provider: "anthropic",
    model: "claude-haiku-4-5",
    language: "en",
    name: "Test",
  };
  await createBuddyInstance({
    config,
    configPath: join(this.persistTmpDir, "config.json"),
    templatesDir: defaultTemplatesDir(),
  });
  this.recoverySpawns = [];
  this.sessionFileByName = new Map();
});

When("a new session starts with file {string}", function (this: SessionPersistenceWorld, sessionFile: string) {
  persistLiveSession(this.buddyDir!, sessionFile);
});

Given(
  "a session is running with persisted path {string}",
  function (this: SessionPersistenceWorld, sessionFile: string) {
    persistLiveSession(this.buddyDir!, sessionFile);
    this.lifecycle = new SessionLifecycle({
      rootDir: this.buddyDir!,
      sessionId: "test-session",
      sessionFile,
      // NFR-TEST-02: without this the production default applied and shutdown
      // forked a real detached reflect child on every run of this suite.
      spawnReflect: (options) => {
        this.recoverySpawns!.push(options);
        return 1;
      },
    });
  },
);

When("the app shuts down gracefully", async function (this: SessionPersistenceWorld) {
  await this.lifecycle!.shutdown();
});

function writeSessionFile(
  dir: string,
  sessionFile: string,
  userMessages: string[],
): string {
  const fullPath = join(dir, sessionFile.replace("/tmp/", "killed-"));
  const lines: string[] = [
    JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "[System: session-start context — not visible to the user]" }] } }),
    ...userMessages.map((text) =>
      JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text }] } }),
    ),
  ];
  writeFileSync(fullPath, lines.join("\n") + "\n");
  return fullPath;
}

Given(
  "the app was killed leaving live session {string} with user messages",
  function (this: SessionPersistenceWorld, sessionFile: string) {
    const fullPath = writeSessionFile(this.persistTmpDir!, sessionFile, ["hello there", "one more thing"]);
    this.sessionFileByName!.set(sessionFile, fullPath);
    persistLiveSession(this.buddyDir!, fullPath);
  },
);

Given(
  "the app was killed leaving live session {string} with no user messages",
  function (this: SessionPersistenceWorld, sessionFile: string) {
    const fullPath = writeSessionFile(this.persistTmpDir!, sessionFile, []);
    this.sessionFileByName!.set(sessionFile, fullPath);
    persistLiveSession(this.buddyDir!, fullPath);
  },
);

Given(
  "a previous session's reflect completed and cleared the live session marker",
  function (this: SessionPersistenceWorld) {
    clearSessionPersistence(this.buddyDir!);
  },
);

When("the app boots", function (this: SessionPersistenceWorld) {
  this.recoverySpawns = [];
  recoverStaleSession(this.buddyDir!, (options) => {
    this.recoverySpawns!.push(options);
    return 1;
  });
});

Then(
  "consolidation-state.json contains liveSessionFile {string}",
  function (this: SessionPersistenceWorld, expected: string) {
    const state = loadConsolidationState(this.buddyDir!);
    assert.equal(state.liveSessionFile, expected);
  },
);

Then(
  "consolidation-state.json has liveSessionFile cleared",
  function (this: SessionPersistenceWorld) {
    const state = loadConsolidationState(this.buddyDir!);
    assert.ok(state.liveSessionFile === null || state.liveSessionFile === undefined);
  },
);

Then(
  "a session-end reflect spawn was requested for {string}",
  function (this: SessionPersistenceWorld, sessionFile: string) {
    const calls = (this.recoverySpawns ?? []).filter((call) => call.mode === "session-end");
    assert.ok(calls.length > 0, "expected a session-end reflect spawn");
    const expectedPath = this.sessionFileByName?.get(sessionFile) ?? sessionFile;
    assert.equal(calls[0].forkedSessionFile, expectedPath);
  },
);

Then("no reflect spawn was requested", function (this: SessionPersistenceWorld) {
  assert.equal(this.recoverySpawns?.length ?? 0, 0);
});

Given("the session has zero completed turns", function (this: SessionPersistenceWorld) {
  // turnCount starts at 0 — this step documents the precondition.
});

Given("at least one turn has completed", async function (this: SessionPersistenceWorld) {
  this.lifecycle!.recordUserPrompt();
  await this.lifecycle!.handleEvent({ type: "agent_end" } as never);
});

Given(
  "the session has system-initiated turns but no user prompts",
  async function (this: SessionPersistenceWorld) {
    await this.lifecycle!.handleEvent({ type: "agent_end" } as never);
  },
);
