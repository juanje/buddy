// tests/unit/custom-provider-auth.test.ts — FR-PROVIDER-05 auth health and
// re-key for custom providers.
//
// The credential-state reader runs against real temp models.json/auth.json
// files (the exact state registration leaves). The health check's probe is
// injected, because what it must decide — a rejected token is a re-key, an
// unreachable endpoint is not — is the classification FR-PROVIDER-03 already
// owns; the real probe's own classification is checked against a real local
// server below.

import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  readCustomProviderAuthStates,
  runCustomProviderHealthChecks,
} from "../../backends/custom-provider-auth";
import { probeEndpoint, type EndpointProbeResult } from "../../backends/endpoint-probe";
import { AUTH_FILE_MODE } from "../../shared/defaults";
import { logEvent } from "../../backends/app-logger";
import { findRecentAuthErrorInLogs } from "../../backends/auth-error";
import { toIsoDay } from "../../shared/dates";

function tempDir(): { dir: string; modelsPath: string; authPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "buddy-custom-auth-"));
  return { dir, modelsPath: join(dir, "models.json"), authPath: join(dir, "auth.json") };
}

function writeModels(
  modelsPath: string,
  providers: Record<string, Record<string, unknown>>,
): void {
  writeFileSync(modelsPath, JSON.stringify({ providers }, null, 2));
}

function writeAuth(authPath: string, entries: Record<string, unknown>): void {
  writeFileSync(authPath, JSON.stringify(entries), { mode: AUTH_FILE_MODE });
}

const GATEWAY: Record<string, unknown> = {
  name: "Gateway",
  baseUrl: "https://gateway.example.com/v1",
  api: "openai-completions",
  models: [{ id: "test-model", contextWindow: 32768 }],
};

describe("readCustomProviderAuthStates (FR-PROVIDER-05)", () => {
  it("reports the stored token from auth.json", () => {
    const { modelsPath, authPath } = tempDir();
    writeModels(modelsPath, { "custom-gw": GATEWAY });
    writeAuth(authPath, { "custom-gw": { type: "api_key", key: "gateway-token" } });

    const states = readCustomProviderAuthStates(modelsPath, authPath);

    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({
      id: "custom-gw",
      baseUrl: "https://gateway.example.com/v1",
      api: "openai-completions",
      storedKey: "gateway-token",
      hasFileKey: false,
    });
  });

  it("reports the keyless placeholder as a file key, not a stored token", () => {
    const { modelsPath, authPath } = tempDir();
    writeModels(modelsPath, { "custom-gw": { ...GATEWAY, apiKey: "local" } });

    const states = readCustomProviderAuthStates(modelsPath, authPath);

    expect(states).toHaveLength(1);
    expect(states[0].storedKey).toBeUndefined();
    expect(states[0].hasFileKey).toBe(true);
  });

  it("reports a provider with no credential of any kind", () => {
    const { modelsPath, authPath } = tempDir();
    writeModels(modelsPath, { "custom-gw": GATEWAY });

    const states = readCustomProviderAuthStates(modelsPath, authPath);

    expect(states).toHaveLength(1);
    expect(states[0].storedKey).toBeUndefined();
    expect(states[0].hasFileKey).toBe(false);
  });

  it("never lists an id that collides with a Pi built-in", () => {
    // A hand edit can reintroduce a collision; listing it as a custom
    // provider would re-attach the built-in's remote catalog.
    const { modelsPath, authPath } = tempDir();
    writeModels(modelsPath, { openai: GATEWAY });

    expect(readCustomProviderAuthStates(modelsPath, authPath)).toEqual([]);
  });

  it("tolerates a missing or unparseable models.json", () => {
    const { modelsPath, authPath } = tempDir();
    expect(readCustomProviderAuthStates(modelsPath, authPath)).toEqual([]);
    writeFileSync(modelsPath, "{ not json");
    expect(readCustomProviderAuthStates(modelsPath, authPath)).toEqual([]);
  });
});

describe("runCustomProviderHealthChecks (FR-PROVIDER-05)", () => {
  /** Records what the check asked, and answers as the scenario needs. */
  function probeDouble(
    answer: (baseUrl: string, api: string, apiKey: string) => EndpointProbeResult,
  ): { probe: typeof probeEndpoint; calls: Array<{ baseUrl: string; api: string; apiKey: string }> } {
    const calls: Array<{ baseUrl: string; api: string; apiKey: string }> = [];
    return {
      calls,
      probe: (async (baseUrl: string, api: string, apiKey: string) => {
        calls.push({ baseUrl, api, apiKey });
        return answer(baseUrl, api, apiKey);
      }) as typeof probeEndpoint,
    };
  }

  it("marks a rejected token for re-authentication", async () => {
    const { modelsPath, authPath } = tempDir();
    writeModels(modelsPath, { "custom-gw": GATEWAY });
    writeAuth(authPath, { "custom-gw": { type: "api_key", key: "stale" } });
    const { probe, calls } = probeDouble(() => ({
      ok: false,
      error: "rejected",
      rejected: true,
    }));

    const needsReauth = await runCustomProviderHealthChecks({ modelsPath, authPath, probe });

    expect(needsReauth.has("custom-gw")).toBe(true);
    expect(calls).toEqual([
      { baseUrl: "https://gateway.example.com/v1", api: "openai-completions", apiKey: "stale" },
    ]);
  });

  it("does not mark an unreachable endpoint — that is a different user action", async () => {
    const { modelsPath, authPath } = tempDir();
    writeModels(modelsPath, { "custom-gw": GATEWAY });
    writeAuth(authPath, { "custom-gw": { type: "api_key", key: "stale" } });
    const { probe } = probeDouble(() => ({ ok: false, error: "could not reach" }));

    const needsReauth = await runCustomProviderHealthChecks({ modelsPath, authPath, probe });

    expect(needsReauth.has("custom-gw")).toBe(false);
  });

  it("never probes a keyless provider — a valid configured state", async () => {
    const { modelsPath, authPath } = tempDir();
    writeModels(modelsPath, { "custom-gw": { ...GATEWAY, apiKey: "local" } });
    const { probe, calls } = probeDouble(() => ({ ok: true }));

    const needsReauth = await runCustomProviderHealthChecks({ modelsPath, authPath, probe });

    expect(needsReauth.has("custom-gw")).toBe(false);
    expect(calls).toEqual([]);
  });

  it("marks a provider with no credential at all, without probing", async () => {
    // No credential means the SDK filters the provider out of getAvailable()
    // and the first message fails: the boot gate must show the auth card
    // (FR-AUTH-02b parity), not a chat that dies on send.
    const { modelsPath, authPath } = tempDir();
    writeModels(modelsPath, { "custom-gw": GATEWAY });
    const { probe, calls } = probeDouble(() => ({ ok: true }));

    const needsReauth = await runCustomProviderHealthChecks({ modelsPath, authPath, probe });

    expect(needsReauth.has("custom-gw")).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe("probeEndpoint reports a rejected token structurally (FR-PROVIDER-05)", () => {
  async function startServer(status: number): Promise<{ server: http.Server; url: string }> {
    const server = http.createServer((_req, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    return { server, url: `http://127.0.0.1:${port}/v1` };
  }

  it("flags 401 and 403 as rejected, not merely failed", async () => {
    for (const status of [401, 403]) {
      const { server, url } = await startServer(status);
      try {
        const result = await probeEndpoint(url, "openai-completions", "tok");
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.rejected).toBe(true);
          expect(result.error).toMatch(/rejected the token/i);
        }
      } finally {
        server.closeAllConnections?.();
        server.close();
      }
    }
  });

  it("does not flag an unreachable endpoint as rejected", async () => {
    const result = await probeEndpoint("http://127.0.0.1:9/v1", "openai-completions", "tok", {
      timeoutMs: 1000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rejected).toBeUndefined();
    }
  });
});

describe("background auth errors name a custom provider (FR-PROVIDER-05)", () => {
  it("attributes a logged failure to the registered custom id", () => {
    const dir = mkdtempSync(join(tmpdir(), "buddy-custom-auth-root-"));
    try {
      logEvent(dir, {
        event: "reflect_error",
        session: "s1",
        mode: "session_end",
        message: "401 auth failed for custom-gw",
      });

      const found = findRecentAuthErrorInLogs(dir, new Date(), ["custom-gw"]);

      expect(found?.provider).toBe("custom-gw");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still falls back to the cloud heuristics for unknown ids", () => {
    const dir = mkdtempSync(join(tmpdir(), "buddy-custom-auth-root-"));
    try {
      logEvent(dir, {
        event: "reflect_error",
        session: "s1",
        mode: "session_end",
        message: "401 auth failed for custom-gw",
      });

      const found = findRecentAuthErrorInLogs(dir, new Date());

      expect(found?.provider).toBe("anthropic");
      // The log line is untouched either way: read back to prove it.
      const raw = readFileSync(
        join(dir, ".buddy", "logs", `${toIsoDay(new Date())}.jsonl`),
        "utf8",
      );
      expect(raw).toContain("custom-gw");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
