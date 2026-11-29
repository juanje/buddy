// tests/unit/heartbeat.test.ts — FR-DEFERRED-02 + FR-CONSOL-01/05 heartbeat.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startHeartbeat } from "../../backends/heartbeat";
import type { RunConsolidationOptions } from "../../backends/consolidation-runner";
import { defaultConsolidationState } from "../../shared/consolidation-state";
import { defaultWikiState } from "../../shared/wiki-state";
import { TEST_FROZEN_NOW, TEST_HEARTBEAT_INTERVAL_MS } from "../support/test-constants";

describe("heartbeat", () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function setupBuddyDir(): void {
    dir = mkdtempSync(join(tmpdir(), "buddy-heartbeat-"));
    mkdirSync(join(dir, "agent_brain"), { recursive: true });
  }

  it("notifies frontend of due deferred items on tick", async () => {
    setupBuddyDir();
    writeFileSync(
      join(dir, "agent_brain", "deferred.md"),
      "- **reminder** (2026-07-22, user): Call dentist.\n",
    );

    const onDeferredDue = vi.fn();
    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => false,
      onDeferredDue,
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      now: () => TEST_FROZEN_NOW,
      hasNewContentFn: async () => false,
    });

    await hb.tick();
    hb.stop();

    expect(onDeferredDue).toHaveBeenCalled();
    const lastCall = onDeferredDue.mock.calls.at(-1)?.[0];
    expect(lastCall).toEqual([
      expect.objectContaining({ text: "Call dentist.", overdue: false }),
    ]);
  });

  it("waitForIdle lets an in-flight consolidation finish", async () => {
    setupBuddyDir();
    let releaseConsolidation: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (releaseConsolidation = resolve));
    let started = false;

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => false,
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      now: () => TEST_FROZEN_NOW,
      onDeferredDue: vi.fn(),
      hasNewContentFn: async () => true,
      runConsolidationFn: async () => {
        started = true;
        await gate;
        return { ran: true, completedDepths: [1], state: defaultConsolidationState(), abandonedDepths: [] };
      },
    });
    hb.incrementSessionCounter();
    hb.incrementSessionCounter();
    hb.incrementSessionCounter();

    const tickDone = hb.tick(); // starts the consolidation, gated
    await new Promise((r) => setTimeout(r, 10));
    expect(started).toBe(true);

    const idle = hb.waitForIdle();
    releaseConsolidation!();
    await tickDone;
    await idle; // resolves only after the run finished

    // With nothing in flight it resolves immediately.
    await hb.waitForIdle();
    hb.stop();
  });

  it("waitForIdle gives up after the timeout on a stuck run", async () => {
    setupBuddyDir();
    let releaseConsolidation: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (releaseConsolidation = resolve));

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => false,
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      now: () => TEST_FROZEN_NOW,
      onDeferredDue: vi.fn(),
      hasNewContentFn: async () => true,
      runConsolidationFn: async () => {
        await gate;
        return { ran: true, completedDepths: [1], state: defaultConsolidationState(), abandonedDepths: [] };
      },
    });
    hb.incrementSessionCounter();
    hb.incrementSessionCounter();
    hb.incrementSessionCounter();

    const tickDone = hb.tick();
    await new Promise((r) => setTimeout(r, 10));

    const before = Date.now();
    await hb.waitForIdle(50); // stuck run — bounded wait
    expect(Date.now() - before).toBeLessThan(2000);

    releaseConsolidation!();
    await tickDone;
    hb.stop();
  });

  it("defers consolidation while the user is streaming", async () => {
    setupBuddyDir();
    const runConsolidationFn = vi.fn(async (_options: RunConsolidationOptions) => ({
      ran: true,
      completedDepths: [1],
      state: defaultConsolidationState(), abandonedDepths: [] }));

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => true,
      onDeferredDue: vi.fn(),
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      runConsolidationFn,
      hasNewContentFn: async () => true,
    });

    hb.incrementSessionCounter();
    hb.incrementSessionCounter();
    hb.incrementSessionCounter();

    await hb.tick();
    hb.stop();

    expect(runConsolidationFn).not.toHaveBeenCalled();
  });

  it("runs consolidation when idle and thresholds are met", async () => {
    setupBuddyDir();
    const runConsolidationFn = vi.fn(async (_options: RunConsolidationOptions) => ({
      ran: true,
      completedDepths: [1],
      state: defaultConsolidationState(), abandonedDepths: [] }));

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => false,
      onDeferredDue: vi.fn(),
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      runConsolidationFn,
      hasNewContentFn: async () => true,
    });

    hb.incrementSessionCounter();
    hb.incrementSessionCounter();
    hb.incrementSessionCounter();

    await hb.tick();
    hb.stop();

    expect(runConsolidationFn).toHaveBeenCalledTimes(1);
    const firstCall = runConsolidationFn.mock.calls[0];
    expect(firstCall?.[0]?.targetDepth).toBe(1);
  });

  it("skips consolidation when budget is near limit", async () => {
    setupBuddyDir();
    const runConsolidationFn = vi.fn(async (_options: RunConsolidationOptions) => ({
      ran: true,
      completedDepths: [1],
      state: defaultConsolidationState(), abandonedDepths: [] }));

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => false,
      onDeferredDue: vi.fn(),
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      runConsolidationFn,
      hasNewContentFn: async () => true,
      isBudgetNearLimit: () => true,
    });

    hb.incrementSessionCounter();
    hb.incrementSessionCounter();
    hb.incrementSessionCounter();

    await hb.tick();
    hb.stop();

    expect(runConsolidationFn).not.toHaveBeenCalled();
  });

  it("calls wiki health eval on tick", async () => {
    setupBuddyDir();
    const evaluateWikiHealthFn = vi.fn(async () => ({
      state: defaultWikiState(),
      ran: false,
      repairs: null,
    }));

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => false,
      onDeferredDue: vi.fn(),
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      hasNewContentFn: async () => false,
      evaluateWikiHealthFn,
    });

    await hb.tick();
    hb.stop();

    expect(evaluateWikiHealthFn).toHaveBeenCalledTimes(1);
  });

  it("wiki health failure does not block consolidation", async () => {
    setupBuddyDir();
    const runConsolidationFn = vi.fn(async (_options: RunConsolidationOptions) => ({
      ran: true,
      completedDepths: [1],
      state: defaultConsolidationState(),
      abandonedDepths: [],
    }));
    const evaluateWikiHealthFn = vi.fn(async () => {
      throw new Error("wiki health boom");
    });

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => false,
      onDeferredDue: vi.fn(),
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      runConsolidationFn,
      hasNewContentFn: async () => true,
      evaluateWikiHealthFn,
    });

    hb.incrementSessionCounter();
    hb.incrementSessionCounter();
    hb.incrementSessionCounter();

    await hb.tick();
    hb.stop();

    expect(runConsolidationFn).toHaveBeenCalledTimes(1);
    expect(evaluateWikiHealthFn).toHaveBeenCalled();
  });

  it("calls wiki synthesis eval on tick", async () => {
    setupBuddyDir();
    const evaluateWikiSynthesisFn = vi.fn(async () => ({
      state: defaultWikiState(),
      ran: false,
      pagesCreated: 0,
      candidates: [],
    }));

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => false,
      onDeferredDue: vi.fn(),
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      hasNewContentFn: async () => false,
      evaluateWikiSynthesisFn,
    });

    await hb.tick();
    hb.stop();

    expect(evaluateWikiSynthesisFn).toHaveBeenCalledTimes(1);
  });

  it("wiki synthesis failure does not block consolidation or wiki health", async () => {
    setupBuddyDir();
    const runConsolidationFn = vi.fn(async (_options: RunConsolidationOptions) => ({
      ran: true,
      completedDepths: [1],
      state: defaultConsolidationState(),
      abandonedDepths: [],
    }));
    const evaluateWikiHealthFn = vi.fn(async () => ({
      state: defaultWikiState(),
      ran: false,
      repairs: null,
    }));
    const evaluateWikiSynthesisFn = vi.fn(async () => {
      throw new Error("wiki synthesis boom");
    });

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => false,
      onDeferredDue: vi.fn(),
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      runConsolidationFn,
      hasNewContentFn: async () => true,
      evaluateWikiHealthFn,
      evaluateWikiSynthesisFn,
    });

    hb.incrementSessionCounter();
    hb.incrementSessionCounter();
    hb.incrementSessionCounter();

    await hb.tick();
    hb.stop();

    expect(runConsolidationFn).toHaveBeenCalledTimes(1);
    expect(evaluateWikiHealthFn).toHaveBeenCalled();
    expect(evaluateWikiSynthesisFn).toHaveBeenCalled();
  });

  it("passes streaming gate to wiki synthesis eval", async () => {
    setupBuddyDir();
    const evaluateWikiSynthesisFn = vi.fn(async (_root, _state, _runtime, options) => {
      expect(options?.isStreaming?.()).toBe(true);
      return {
        state: defaultWikiState(),
        ran: false,
        pagesCreated: 0,
        candidates: [],
      };
    });

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => true,
      onDeferredDue: vi.fn(),
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      hasNewContentFn: async () => false,
      evaluateWikiSynthesisFn,
    });

    await hb.tick();
    hb.stop();

    expect(evaluateWikiSynthesisFn).toHaveBeenCalled();
  });

  it("passes budget gate to wiki synthesis eval", async () => {
    setupBuddyDir();
    const evaluateWikiSynthesisFn = vi.fn(async (_root, _state, _runtime, options) => {
      expect(options?.isBudgetNearLimit?.()).toBe(true);
      return {
        state: defaultWikiState(),
        ran: false,
        pagesCreated: 0,
        candidates: [],
      };
    });

    const hb = startHeartbeat({
      rootDir: dir,
      modelRuntime: {} as never,
      isStreaming: () => false,
      onDeferredDue: vi.fn(),
      intervalMs: TEST_HEARTBEAT_INTERVAL_MS,
      hasNewContentFn: async () => false,
      isBudgetNearLimit: () => true,
      evaluateWikiSynthesisFn,
    });

    await hb.tick();
    hb.stop();

    expect(evaluateWikiSynthesisFn).toHaveBeenCalled();
  });
});
