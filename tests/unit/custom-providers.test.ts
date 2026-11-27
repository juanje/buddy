// tests/unit/custom-providers.test.ts — FR-PROVIDER-01 registration logic.
//
// The runtime is a double: refresh/error surface are recorded, no SDK. The
// end-to-end "an actual request reaches the endpoint" proof lives in the BDD
// scenario, which runs the real ModelRuntime against a local HTTP endpoint.

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  importCustomProvidersFile,
  LOCAL_SERVER_COMPAT,
  KEYLESS_PLACEHOLDER_API_KEY,
} from "../../backends/custom-providers";

/** Recorded runtime double: refresh calls, error surface, provider list. */
function makeRuntime(overrides: Partial<{ error: string; providers: string[]; reload: boolean }> = {}) {
  const calls: string[] = [];
  const runtime = {
    calls,
    async refresh() {
      calls.push(overrides.reload ? "refresh(unexpected)" : "refresh");
    },
    async reloadConfig() {
      calls.push("reloadConfig");
    },
    getError: () => overrides.error,
    getProviders: () => (overrides.providers ?? []).map((id) => ({ id })),
    async getAvailable() {
      return [];
    },
  };
  return runtime;
}

function validFile(baseUrl = "http://127.0.0.1:8000/v1"): string {
  return JSON.stringify({
    providers: {
      custom: {
        name: "Gateway",
        baseUrl,
        api: "openai-completions",
        models: [{ id: "test-model", contextWindow: 32768, maxTokens: 1024 }],
      },
    },
  });
}

interface Ctx {
  dir: string;
  modelsPath: string;
  authPath: string;
}

function setup(): Ctx {
  const dir = mkdtempSync(join(tmpdir(), "buddy-custom-providers-unit-"));
  return { dir, modelsPath: join(dir, "models.json"), authPath: join(dir, "auth.json") };
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

async function importFile(
  ctx: Ctx,
  raw: string,
  options: {
    token?: string;
    runtime?: ReturnType<typeof makeRuntime>;
    lookupFn?: never;
    /** FR-PROVIDER-03: these tests cover merge and credential storage, not
     * endpoint reachability, so the probe's fetch is stubbed to accept. */
    endpointFetch?: typeof fetch;
  } = {},
) {
  return importCustomProvidersFile(raw, {
    token: options.token,
    modelsPath: ctx.modelsPath,
    authPath: ctx.authPath,
    runtime: options.runtime ?? makeRuntime({ providers: ["custom"] }),
    lookupFn: options.lookupFn ?? undefined,
    endpointFetch: options.endpointFetch ?? acceptAll,
  });
}

/** A probe fetch that answers 200 to everything. */
const acceptAll = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;

/** DNS double: every hostname resolves to a public address. */
const publicLookup = async () => ["203.0.113.10"];

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("FR-PROVIDER-01 import validation", () => {
  it("rejects a file that is not valid JSON, writing nothing", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(ctx, "{ not json");
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toMatch(/valid JSON/i);
    expect(statSync(ctx.modelsPath, { throwIfNoEntry: false })).toBeUndefined();
    expect(statSync(ctx.authPath, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("rejects a provider without a baseUrl", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(
      ctx,
      JSON.stringify({ providers: { custom: { api: "openai-completions", models: [{ id: "m", contextWindow: 8 }] } } }),
    );
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toMatch(/baseUrl/);
    expect(statSync(ctx.modelsPath, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("rejects a provider with an unsupported api", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(
      ctx,
      JSON.stringify({ providers: { custom: { baseUrl: "http://127.0.0.1:1/v1", api: "grpc", models: [{ id: "m", contextWindow: 8 }] } } }),
    );
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toMatch(/api/);
    expect(statSync(ctx.modelsPath, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("rejects a model without a contextWindow", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(
      ctx,
      JSON.stringify({ providers: { custom: { baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", models: [{ id: "m" }] } } }),
    );
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toMatch(/contextWindow/);
    expect(statSync(ctx.modelsPath, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("rejects a provider id that collides with a Pi built-in", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(
      ctx,
      JSON.stringify({ providers: { openai: { baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", models: [{ id: "m", contextWindow: 8 }] } } }),
    );
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toMatch(/built-in/);
    expect((result as { error: string }).error).toMatch(/openai/);
    expect(statSync(ctx.modelsPath, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("rejects a baseUrl pointed at a cloud metadata address (NFR-SEC-18)", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(
      ctx,
      JSON.stringify({ providers: { custom: { baseUrl: "http://169.254.169.254/v1", api: "openai-completions", models: [{ id: "m", contextWindow: 8 }] } } }),
    );
    expect(result.ok).toBe(false);
    expect(statSync(ctx.modelsPath, { throwIfNoEntry: false })).toBeUndefined();
  });
});

describe("FR-PROVIDER-01 merge and credentials", () => {
  it("merges by id: replaces the same id, leaves every other entry alone", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    writeFileSync(
      ctx.modelsPath,
      JSON.stringify({
        providers: {
          "other-gateway": { name: "Other", baseUrl: "https://other.example.com/v1", api: "anthropic-messages", apiKey: "user-own-key", models: [{ id: "other-model", contextWindow: 8192 }] },
          custom: { name: "Old", baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "old", models: [{ id: "old-model", contextWindow: 4096 }] },
        },
      }),
    );
    const result = await importFile(ctx, validFile());
    expect(result).toEqual({ ok: true, providers: ["custom"] });
    const merged = readJson(ctx.modelsPath).providers as Record<string, { baseUrl: string; apiKey: string }>;
    expect(merged["other-gateway"].apiKey).toBe("user-own-key");
    expect(merged.custom.baseUrl).toBe("http://127.0.0.1:8000/v1");
  });

  it("stores a token in auth.json under the provider id, 0600", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(ctx, validFile(), { token: "gateway-token" });
    expect(result.ok).toBe(true);
    expect(readJson(ctx.authPath)).toEqual({ custom: { type: "api_key", key: "gateway-token" } });
    expect(statSync(ctx.authPath).mode & 0o777).toBe(0o600);
  });

  it("gives a keyless endpoint a placeholder apiKey, never an auth.json entry", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(ctx, validFile());
    expect(result.ok).toBe(true);
    const merged = readJson(ctx.modelsPath).providers as Record<string, { apiKey: string }>;
    expect(merged.custom.apiKey).toBe(KEYLESS_PLACEHOLDER_API_KEY);
    expect(statSync(ctx.authPath, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("leaves an apiKey already present in the imported file alone", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const raw = JSON.stringify({
      providers: { custom: { baseUrl: "http://127.0.0.1:8000/v1", api: "anthropic-messages", apiKey: "in-file", models: [{ id: "m", contextWindow: 8 }] } },
    });
    const result = await importFile(ctx, raw);
    expect(result.ok).toBe(true);
    const merged = readJson(ctx.modelsPath).providers as Record<string, { apiKey: string }>;
    expect(merged.custom.apiKey).toBe("in-file");
  });

  it("refuses to clobber a models.json it cannot read", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    writeFileSync(ctx.modelsPath, "{ broken json that exists");
    const result = await importFile(ctx, validFile());
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toMatch(/models\.json/i);
    expect(readFileSync(ctx.modelsPath, "utf8")).toBe("{ broken json that exists");
  });
});

describe("FR-PROVIDER-01 local servers and runtime refresh", () => {
  it("applies the local-server compat defaults to a loopback provider without compat flags", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(ctx, validFile());
    expect(result.ok).toBe(true);
    const merged = readJson(ctx.modelsPath).providers as Record<string, { compat: unknown }>;
    expect(merged.custom.compat).toEqual(LOCAL_SERVER_COMPAT);
  });

  it("does not apply local-server compat defaults to a hosted gateway", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importCustomProvidersFile(validFile("https://gateway.example.com/v1"), {
      modelsPath: ctx.modelsPath,
      authPath: ctx.authPath,
      runtime: makeRuntime({ providers: ["custom"] }),
      lookupFn: publicLookup,
    });
    expect(result.ok).toBe(true);
    const merged = readJson(ctx.modelsPath).providers as Record<string, { compat?: unknown }>;
    expect(merged.custom.compat).toBeUndefined();
  });

  it("leaves compat flags the file already provides alone", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const raw = JSON.stringify({
      providers: {
        custom: {
          baseUrl: "http://127.0.0.1:8000/v1",
          api: "openai-completions",
          compat: { supportsDeveloperRole: true },
          models: [{ id: "m", contextWindow: 8 }],
        },
      },
    });
    const result = await importFile(ctx, raw);
    expect(result.ok).toBe(true);
    const merged = readJson(ctx.modelsPath).providers as Record<string, { compat: unknown }>;
    expect(merged.custom.compat).toEqual({ supportsDeveloperRole: true });
  });

  it("refreshes the runtime after writing and prefers reloadConfig when present (Pi SDK ≤0.80.x)", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const runtime = makeRuntime({ providers: ["custom"] });
    await importFile(ctx, validFile(), { runtime });
    expect(runtime.calls).toEqual(["reloadConfig"]);
  });

  it("falls back to refresh() when reloadConfig is absent (Pi SDK ≥0.82.x)", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const runtime = makeRuntime({ providers: ["custom"] });
    const withoutReload = {
      refresh: runtime.refresh,
      getError: runtime.getError,
      getProviders: runtime.getProviders,
    };
    const result = await importCustomProvidersFile(validFile(), {
      modelsPath: ctx.modelsPath,
      authPath: ctx.authPath,
      runtime: withoutReload,
    });
    expect(result.ok).toBe(true);
    expect(runtime.calls).toEqual(["refresh"]);
  });

  it("surfaces runtime.getError() after the refresh", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(ctx, validFile(), {
      runtime: makeRuntime({ error: "Provider 'custom' was dropped: malformed provider config", providers: [] }),
    });
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toMatch(/malformed provider config/);
  });

  it("surfaces a provider the runtime dropped without an error message", async () => {
    const ctx = setup();
    dirs.push(ctx.dir);
    const result = await importFile(ctx, validFile(), {
      runtime: makeRuntime({ providers: [] }),
    });
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toMatch(/custom/);
  });
});
