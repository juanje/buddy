// tests/unit/incremental-reflect.test.ts — FR-REFLECT-03 checkpoint reflect.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { SpawnReflectOptions } from "../../backends/reflect-spawn";
import { SessionLifecycle } from "../../backends/session-lifecycle";

describe("SessionLifecycle checkpoint reflect", () => {
  let dir: string;
  const spawns: SpawnReflectOptions[] = [];
  const commits: string[] = [];

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    spawns.length = 0;
    commits.length = 0;
  });

  function lifecycle(): SessionLifecycle {
    return new SessionLifecycle({
      rootDir: dir,
      sessionId: "sess",
      sessionFile: "/tmp/fake-session.jsonl",
      commit: async (rootDir) => {
        commits.push(rootDir);
        return null;
      },
      spawnReflect: (options) => {
        spawns.push(options);
        return 1;
      },
    });
  }

  it("spawns checkpoint reflect on compaction_start", async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-checkpoint-"));
    const lc = lifecycle();

    await lc.handleEvent({
      type: "tool_execution_end",
      toolCall: { name: "write", args: { path: "user/tasks.md" } },
    });
    await lc.handleEvent({ type: "compaction_start" });

    expect(spawns).toHaveLength(1);
    expect(spawns[0].mode).toBe("checkpoint");
  });

  it("commits once at the end of each turn that changed files, and only then", async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-checkpoint-"));
    const lc = lifecycle();

    await lc.handleEvent({ type: "agent_end" });
    expect(commits).toHaveLength(0);

    await lc.handleEvent({
      type: "tool_execution_end",
      toolCall: { name: "write", args: { path: "user/tasks.md" } },
    });
    await lc.handleEvent({ type: "agent_end" });
    expect(commits).toEqual([dir]);
  });

  it("does not spawn checkpoint reflect without activity", async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-checkpoint-"));
    const lc = lifecycle();

    await lc.handleEvent({ type: "agent_end" });
    await lc.handleEvent({ type: "agent_end" });

    expect(spawns).toHaveLength(0);
  });

  it("does not spawn checkpoint reflect on turn count alone", async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-checkpoint-"));
    const lc = lifecycle();

    for (let i = 0; i < 20; i++) {
      await lc.handleEvent({
        type: "tool_execution_end",
        toolCall: { name: "write", args: { path: `user/turn-${i}.md` } },
      });
      await lc.handleEvent({ type: "agent_end" });
    }

    expect(spawns).toHaveLength(0);
  });

  it("does not spawn checkpoint reflect on compaction without activity", async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-checkpoint-"));
    const lc = lifecycle();

    await lc.handleEvent({ type: "compaction_start" });

    expect(spawns).toHaveLength(0);
  });

  it("does not spawn session-end reflect when only system turns occurred", async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-session-end-"));
    const lc = lifecycle();

    await lc.handleEvent({ type: "agent_end" });
    await lc.shutdown();

    expect(spawns).toHaveLength(0);
  });

  it("spawns session-end reflect when user prompted", async () => {
    dir = mkdtempSync(join(tmpdir(), "buddy-session-end-"));
    const lc = lifecycle();

    lc.recordUserPrompt();
    await lc.handleEvent({ type: "agent_end" });
    await lc.shutdown();

    expect(spawns).toHaveLength(1);
    expect(spawns[0].mode).toBe("session-end");
  });
});
