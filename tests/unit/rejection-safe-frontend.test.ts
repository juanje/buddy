// tests/unit/rejection-safe-frontend.test.ts — a rejected worker→frontend
// notification must never exit the worker process. Node exits with code 1 on
// an unhandled rejection, which turned a transient frontend hiccup into a
// crash loop with a lost-connection banner and an empty Settings.

import { describe, expect, it, vi } from "vitest";

import { rejectionSafeFrontend } from "../../backends/agent-worker";
import type { FrontendAPI } from "../../shared/api";

type AnyFrontendMethod = (...args: unknown[]) => Promise<void>;

// The real signatures take payloads; only the return shape matters here.
interface FakeApi extends FrontendAPI {
  onMaintenancePaused: AnyFrontendMethod;
  onAgentEvent: AnyFrontendMethod;
  onWorkerError: AnyFrontendMethod;
}
// call sites pass the payloads the real signatures require

function fakeApi(): FakeApi {
  return {
    onMaintenancePaused: () => Promise.reject(new Error("RPC transport closed")),
    onAgentEvent: () => Promise.resolve(),
    onWorkerError: () => {
      throw new Error("sync throw");
    },
  } as unknown as FakeApi;
}

describe("rejectionSafeFrontend", () => {
  it("keeps a rejected notification from becoming an unhandled rejection", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const safe = rejectionSafeFrontend(fakeApi());

    const call = safe.onMaintenancePaused({ depth: 1, consecutiveFailures: 3 });
    await new Promise((r) => setTimeout(r, 10));

    // The rejection is logged, not left unhandled: if it were, this test
    // process would die the same way the worker did.
    expect(errorSpy).toHaveBeenCalledWith(
      "[frontend] onMaintenancePaused RPC failed:",
      expect.objectContaining({ message: "RPC transport closed" }),
    );
    // A caller that awaits still sees the original result.
    await expect(call).rejects.toThrow("RPC transport closed");
    errorSpy.mockRestore();
  });

  it("passes a successful notification through unchanged", async () => {
    const safe = rejectionSafeFrontend(fakeApi());
    await expect(safe.onAgentEvent({ type: "message_update" } as never)).resolves.toBeUndefined();
  });

  it("still throws synchronously when the underlying call throws", () => {
    const safe = rejectionSafeFrontend(fakeApi());
    expect(() => safe.onWorkerError("boom")).toThrow("sync throw");
  });
});
