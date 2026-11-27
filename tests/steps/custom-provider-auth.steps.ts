// tests/steps/custom-provider-auth.steps.ts — FR-PROVIDER-05 auth health and
// re-key for custom providers.
//
// Everything runs against the real backend on a temp config directory: the
// models.json/auth.json state is written by the steps exactly as registration
// leaves it, the health check probes a real local HTTP gateway (recording the
// requests it received, so "skipped" can be proven, not assumed), and the
// boot-gate scenario drives the same wiring the app uses at session boot.

import { After, Given, Then, When } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { get } from "svelte/store";

import { buildAuthStatus } from "../../backends/auth-status";
import { findRecentAuthErrorInLogs, shouldEmitBootAuthCard } from "../../backends/auth-error";
import { logEvent } from "../../backends/app-logger";
import { buildProviderList } from "../../backends/provider-list";
import { AUTH_FILE_MODE } from "../../shared/defaults";
import {
  createSettingsController,
  type SettingsController,
} from "../../src/lib/settings-controller";
import { buildMockWorker } from "../support/settings-fixtures";
import type { BuddyWorld } from "../support/world";
import type { SetupConfig } from "../../shared/api";

/** A probe request as recorded by the scenario's gateway. */
interface RecordedRequest {
  url: string;
  authorization?: string;
}

interface CustomAuthWorld extends BuddyWorld {
  // Shared with custom-provider.steps' ProviderWorld (same runtime World
  // instance): the "a temp buddy config directory" Given sets these.
  configDir?: string;
  modelsPath?: string;
  authPath?: string;
  sourcePath?: string;
  /** The scenario's gateway (running or not). */
  gatewayServer?: http.Server;
  gatewayPort?: number;
  gatewayRequests?: RecordedRequest[];
  /** Provider ids the custom health check marked for re-authentication. */
  customNeedsReauth?: Set<string>;
  settings?: SettingsController;
  appConfig?: SetupConfig;
  bootAuthErrorEmitted?: boolean;
}

/** Imported lazily so the scenarios fail on the missing behaviour (the module
 * arrives with the feat commit) instead of the whole step file failing to
 * load and proving nothing. */
async function authModule(): Promise<typeof import("../../backends/custom-provider-auth")> {
  return import("../../backends/custom-provider-auth");
}

/** A port number with nothing listening on it. */
async function unusedPort(): Promise<number> {
  const probe = http.createServer(() => {});
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function startGateway(
  world: CustomAuthWorld,
  accept: (authorization: string | undefined) => boolean,
): Promise<void> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? "", authorization: req.headers.authorization });
    if (accept(req.headers.authorization)) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    } else {
      res.writeHead(401, { "content-type": "application/json" });
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  world.gatewayServer = server;
  world.gatewayPort = (server.address() as AddressInfo).port;
  world.gatewayRequests = requests;
}

/** Where a registered provider's baseUrl points: the scenario's gateway when
 * one was started, a dead port otherwise (nothing probes it in those
 * scenarios — that is the point being asserted). */
function gatewayBaseUrl(world: CustomAuthWorld): string {
  return `http://127.0.0.1:${world.gatewayPort ?? 9}/v1`;
}

function registerProvider(
  world: CustomAuthWorld,
  id: string,
  credential: { token?: string; placeholder?: boolean },
): void {
  const entry: Record<string, unknown> = {
    name: "Gateway",
    baseUrl: gatewayBaseUrl(world),
    api: "openai-completions",
    models: [{ id: "test-model", contextWindow: 32768, maxTokens: 1024 }],
  };
  if (credential.token !== undefined) {
    // Hand-registered state, identical to what the import path writes: the
    // token lives in auth.json (pi-ai api_key shape), not in models.json.
    const auth = world.authPath!;
    let current: Record<string, unknown> = {};
    try {
      current = JSON.parse(readFileSync(auth, "utf8")) as Record<string, unknown>;
    } catch {
      // No auth file yet.
    }
    writeFileSync(
      auth,
      JSON.stringify({ ...current, [id]: { type: "api_key", key: credential.token } }),
      { mode: AUTH_FILE_MODE },
    );
  } else if (credential.placeholder) {
    entry.apiKey = "local";
  }
  writeFileSync(world.modelsPath!, JSON.stringify({ providers: { [id]: entry } }, null, 2));
  // The re-import When reads the file the registration wrote.
  writeFileSync(world.sourcePath!, JSON.stringify({ providers: { [id]: entry } }, null, 2));
}

After(function (this: CustomAuthWorld) {
  if (this.gatewayServer) {
    this.gatewayServer.closeAllConnections?.();
    this.gatewayServer.close();
    this.gatewayServer = undefined;
  }
  if (this.configDir) rmSync(this.configDir, { recursive: true, force: true });
  this.configDir = undefined;
});

Given("a custom provider gateway that accepts any token", async function (this: CustomAuthWorld) {
  await startGateway(this, () => true);
});

Given(
  "a custom provider gateway that rejects the token {string} with HTTP {int}",
  async function (this: CustomAuthWorld, token: string, _status: number) {
    await startGateway(this, (authorization) => authorization !== `Bearer ${token}`);
  },
);

Given("a custom provider gateway that is not running", async function (this: CustomAuthWorld) {
  this.gatewayPort = await unusedPort();
  this.gatewayRequests = [];
});

Given(
  "provider {string} is registered in the buddy models file with token {string}",
  function (this: CustomAuthWorld, id: string, token: string) {
    registerProvider(this, id, { token });
  },
);

Given(
  "provider {string} is registered in the buddy models file with the keyless placeholder",
  function (this: CustomAuthWorld, id: string) {
    registerProvider(this, id, { placeholder: true });
  },
);

Given(
  "provider {string} is registered in the buddy models file with no credential",
  function (this: CustomAuthWorld, id: string) {
    registerProvider(this, id, {});
  },
);

Given(
  "a reflect failed with auth error naming provider {string}",
  function (this: CustomAuthWorld, provider: string) {
    this.rootDir = join(this.configDir!, "buddy");
    const message = `401 auth failed for ${provider}`;
    logEvent(this.rootDir, { event: "reflect_error", session: "s1", mode: "session_end", message });
    this.bootAuthErrorEmitted = false;
  },
);

/** buildAuthStatus against the real backend state, with the cloud half held
 * deterministic (no credential anywhere): only the custom entries vary. */
async function buildStatusFor(world: CustomAuthWorld) {
  const mod = await authModule();
  const runtime = {
    getProviderAuthStatus: () => ({ configured: false }),
    isUsingOAuth: () => false,
  };
  return buildAuthStatus(runtime as never, {
    readCredential: () => undefined,
    customProviders: mod.readCustomProviderAuthStates(world.modelsPath!, world.authPath!),
    needsReauthProviders: world.customNeedsReauth ?? new Set<string>(),
  });
}

When("auth status is built", async function (this: CustomAuthWorld) {
  await buildStatusFor(this);
});

Then(
  "the auth status lists {string} as authenticated with an API key",
  async function (this: CustomAuthWorld, provider: string) {
    const status = await buildStatusFor(this);
    const entry = status.providers.find((p) => p.buddyProvider === provider);
    assert.ok(entry, `auth status has no entry for ${provider}`);
    assert.equal(entry.hasAuth, true);
    assert.equal(entry.authType, "api_key");
    assert.equal(entry.needsReauth, undefined);
  },
);

Then(
  "the auth status lists {string} as configured without a credential",
  async function (this: CustomAuthWorld, provider: string) {
    const status = await buildStatusFor(this);
    const entry = status.providers.find((p) => p.buddyProvider === provider);
    assert.ok(entry, `auth status has no entry for ${provider}`);
    // Keyless is a valid configured state, not a missing credential.
    assert.equal(entry.hasAuth, true);
    assert.equal(entry.needsReauth, undefined);
  },
);

Then(
  "the auth status lists {string} as needing re-authentication",
  async function (this: CustomAuthWorld, provider: string) {
    const status = await buildStatusFor(this);
    const entry = status.providers.find((p) => p.buddyProvider === provider);
    assert.ok(entry, `auth status has no entry for ${provider}`);
    assert.equal(entry.needsReauth, true);
    assert.equal(entry.hasAuth, false);
  },
);

async function runHealthCheck(world: CustomAuthWorld): Promise<void> {
  const mod = await authModule();
  world.customNeedsReauth = await mod.runCustomProviderHealthChecks({
    modelsPath: world.modelsPath,
    authPath: world.authPath,
    timeoutMs: 2000,
  });
}

When("the custom provider health check runs", async function (this: CustomAuthWorld) {
  await runHealthCheck(this);
});

When("the custom provider health check runs again", async function (this: CustomAuthWorld) {
  await runHealthCheck(this);
});

Then(
  "the health check marks {string} for re-authentication",
  function (this: CustomAuthWorld, provider: string) {
    assert.ok(
      this.customNeedsReauth?.has(provider),
      `health check did not mark ${provider}; marked: ${[...(this.customNeedsReauth ?? [])].join(", ") || "none"}`,
    );
  },
);

Then(
  "the health check does not mark {string} for re-authentication",
  function (this: CustomAuthWorld, provider: string) {
    assert.ok(
      !this.customNeedsReauth?.has(provider),
      `health check marked ${provider} for re-authentication`,
    );
  },
);

Then("the health check did not probe the endpoint", function (this: CustomAuthWorld) {
  // A keyless provider is never probed: its endpoint may legitimately be
  // down, and reachability is FR-PROVIDER-03's concern, not a re-key prompt.
  assert.deepEqual(this.gatewayRequests ?? [], []);
});

When(
  "the user re-imports the models.json file with token {string}",
  async function (this: CustomAuthWorld, token: string) {
    const raw = readFileSync(this.sourcePath!, "utf8");
    const { importCustomProvidersFile } = await import("../../backends/custom-providers");
    const result = await importCustomProvidersFile(raw, {
      token,
      modelsPath: this.modelsPath,
      authPath: this.authPath,
      probeTimeoutMs: 2000,
    });
    assert.ok(result.ok, `re-import failed: ${result.ok ? "" : result.error}`);
  },
);

Then(
  "settings shows the token expired state for {string}",
  async function (this: CustomAuthWorld, provider: string) {
    const world = this;
    if (!this.settings) {
      this.appConfig = {
        rootDir: join(world.configDir!, "buddy"),
        provider: provider as SetupConfig["provider"],
        model: "test-model",
        language: "en",
      };
      this.settings = createSettingsController({
        worker: buildMockWorker({
          getAuthStatus: async () => buildStatusFor(world),
          listProviders: async () =>
            buildProviderList(await buildStatusFor(world), { modelsPath: world.modelsPath }),
          listModels: async () => [],
        }),
        getConfig: () => world.appConfig!,
        onConfigChange: (config) => {
          world.appConfig = config;
        },
        version: "0.1.0",
      });
      this.settings.openSettings();
    }
    for (let i = 0; i < 100; i++) {
      const reauth = get(this.settings.reauthProviders);
      if (reauth.includes(provider as SetupConfig["provider"])) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail("settings did not surface the re-key state for the custom provider");
  },
);

When("the app boots after a custom provider auth failure", async function (this: CustomAuthWorld) {
  const mod = await authModule();
  this.customNeedsReauth = await mod.runCustomProviderHealthChecks({
    modelsPath: this.modelsPath,
    authPath: this.authPath,
  });
  const bootError = findRecentAuthErrorInLogs(this.rootDir!, new Date(), ["custom"]);
  assert.ok(bootError, "no background auth error found in the logs");
  assert.equal(bootError.provider, "custom");
  this.connect(this.rootDir, { force: true });
  if (shouldEmitBootAuthCard(bootError, this.customNeedsReauth)) {
    this.controller.handleAuthError(bootError);
    this.bootAuthErrorEmitted = true;
  }
});
