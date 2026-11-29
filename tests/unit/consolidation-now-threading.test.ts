// tests/unit/consolidation-now-threading.test.ts — a consolidation run must
// have ONE date source. runConsolidation's injectable `now` reaches the
// maintenance session opener (and through it the maintenance system prompt's
// date line), not only the user prompt header. Without the threading, a
// backfill run for a past day showed the model two different dates and the
// journal entries and weeklies landed on the wrong days.

import { describe, expect, it } from "vitest";

import { createMaintenanceSession } from "../../backends/consolidation-runner";

function fakeSession(): never {
  // Shape needed by the guards createMaintenanceSession installs: a hookable
  // session surface. Only the clock threading is under test here.
  const hooks = { beforeToolCall: undefined, afterToolCall: undefined };
  return {
    prompt: async () => "",
    dispose: async () => {},
    subscribe: () => () => {},
    hooks,
    agent: { beforeToolCall: undefined, afterToolCall: undefined },
  } as never;
}

describe("maintenance session clock threading", () => {
  it("passes the consolidation's now to the session opener", async () => {
    const seen: Array<Date | undefined> = [];
    await createMaintenanceSession({
      rootDir: "/tmp",
      modelRuntime: {} as never,
      depth: 1,
      now: new Date("2026-11-25T19:00:00"),
      openSession: async (config) => {
        seen.push(config.now);
        return fakeSession();
      },
    });
    expect(seen).toEqual([new Date("2026-11-25T19:00:00")]);
  });
});
