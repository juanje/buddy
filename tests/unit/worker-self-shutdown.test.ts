// tests/unit/worker-self-shutdown.test.ts — the worker owns its shutdown.
//
// A close must not depend on the frontend's RPC handshake: the window can be
// destroyed while the worker is busy (the RPC then races a 2s frontend timeout
// and loses), the app can crash, or the dev process can be killed. When the
// transport dies, the worker runs the shutdown sequence itself and exits.
// Found live: three closes in one day died mid-work with no session end.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main } from "../../backends/agent-worker";

let configDir: string;
let previousConfigDir: string | undefined;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "buddy-worker-self-shutdown-"));
  previousConfigDir = process.env.BUDDY_CONFIG_DIR;
  // An empty config dir means first run: no session to end, the test observes
  // the wiring — transport death reaches the shutdown sequence and exits.
  process.env.BUDDY_CONFIG_DIR = configDir;
});

afterEach(() => {
  if (previousConfigDir === undefined) delete process.env.BUDDY_CONFIG_DIR;
  else process.env.BUDDY_CONFIG_DIR = previousConfigDir;
  rmSync(configDir, { recursive: true, force: true });
});

function streams() {
  return {
    readable: new Readable({ read() {} }),
    writable: new Writable({ write(_c: unknown, _e: string, cb: (e?: Error | null) => void) { cb(); } }),
  };
}

async function waitFor(predicate: () => boolean, ms = 5000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return predicate();
}

describe("worker self-shutdown", () => {
  it("ends the worker when the frontend transport dies", async () => {
    const exitProcess = vi.fn();
    const s = streams();
    await main({ streams: s, exitProcess });

    // The frontend is gone: stdin reaches EOF.
    s.readable.push(null);
    s.readable.emit("end");

    expect(await waitFor(() => exitProcess.mock.calls.length > 0)).toBe(true);
    expect(exitProcess).toHaveBeenCalledWith(0);
  });

  it("ends the worker on SIGTERM", async () => {
    const exitProcess = vi.fn();
    const s = streams();
    await main({ streams: s, exitProcess });

    process.emit("SIGTERM");
    expect(await waitFor(() => exitProcess.mock.calls.length > 0)).toBe(true);
    expect(exitProcess).toHaveBeenCalledWith(0);
  });

  it("does not exit while the frontend transport is alive", async () => {
    const exitProcess = vi.fn();
    const s = streams();
    await main({ streams: s, exitProcess });

    expect(await waitFor(() => exitProcess.mock.calls.length > 0, 500)).toBe(false);
  });
});
