// tests/steps/custom-provider.steps.ts — FR-PROVIDER-01 custom provider
// registration.
//
// Everything runs against the real backend (validation, merge, auth.json,
// runtime refresh) on a temp config directory, and a real local HTTP endpoint
// answers the end-to-end chat request — the only fakes are the transport
// (no kkrpc, no Tauri dialog) and, where noted, the runtime's error state.

import { After, Given, Then, When } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CustomProviderImportResult } from "../../shared/api";
import type { SettingsController } from "../../src/lib/settings-controller";
import type { SetupController } from "../../src/lib/setup-controller";
import { buildMockWorker } from "../support/settings-fixtures";
import { advanceToProviderStep } from "../support/setup-wizard-helpers";
import { wizardOf } from "../support/setup-wizard-factory";
import type { BuddyWorld } from "../support/world";

/** Shape of the runtime double the steps build around the real ModelRuntime. */
interface RuntimeLike {
  refresh(): Promise<unknown>;
  getError(): string | undefined;
  getProviders(): readonly { id: string }[];
  getAvailable(providerId?: string): Promise<readonly { id: string }[]>;
}

interface ProviderWorld extends BuddyWorld {
  configDir?: string;
  modelsPath?: string;
  authPath?: string;
  sourcePath?: string;
  endpointPort?: number;
  endpointServer?: http.Server;
  endpointRequests?: Array<{ url: string; authorization?: string }>;
  runtime?: RuntimeLike;
  /** Single-flight creation promise; see runtimeOf. */
  runtimePromise?: Promise<RuntimeLike>;
  dropProviderAfterImport?: boolean;
  /** FR-PROVIDER-02: wrap the runtime so getAvailable returns nothing. */
  noModelsForProvider?: boolean;
  importToken?: string;
  importOk?: boolean;
  lastImport?: CustomProviderImportResult;
  settings?: SettingsController;
  wizard?: SetupController;
  agentSession?: AgentSessionLike;
}

interface AgentSessionLike {
  prompt(text: string, options: { streamingBehavior: string }): Promise<unknown>;
}

const KEYLESS_PLACEHOLDER_API_KEY = "local";

/** Variant file contents for the invalid-import Scenario Outline. */
const INVALID_VARIANTS: Record<string, { content: string; error: RegExp }> = {
  "does not parse as JSON": {
    content: "{ not json at all",
    error: /valid JSON/i,
  },
  "has a provider without a baseUrl": {
    content: JSON.stringify({
      providers: { custom: { api: "openai-completions", models: [{ id: "m", contextWindow: 8192 }] } },
    }),
    error: /baseUrl/i,
  },
  "has a provider with an unsupported api": {
    content: JSON.stringify({
      providers: {
        custom: {
          baseUrl: "http://127.0.0.1:1/v1",
          api: "grpc",
          models: [{ id: "m", contextWindow: 8192 }],
        },
      },
    }),
    error: /api/i,
  },
  "has a model without a contextWindow": {
    content: JSON.stringify({
      providers: {
        custom: {
          baseUrl: "http://127.0.0.1:1/v1",
          api: "openai-completions",
          models: [{ id: "m", maxTokens: 1024 }],
        },
      },
    }),
    error: /contextWindow/,
  },
  "reuses a built-in provider id": {
    content: JSON.stringify({
      providers: {
        openai: {
          baseUrl: "http://127.0.0.1:1/v1",
          api: "openai-completions",
          models: [{ id: "m", contextWindow: 8192 }],
        },
      },
    }),
    error: /built-in/,
  },
  "points at a cloud metadata address": {
    content: JSON.stringify({
      providers: {
        custom: {
          baseUrl: "http://169.254.169.254/v1",
          api: "openai-completions",
          models: [{ id: "m", contextWindow: 8192 }],
        },
      },
    }),
    error: /metadata|credentials/i,
  },
};

async function startEndpoint(world: ProviderWorld): Promise<void> {
  if (world.endpointServer) return;
  const requests: Array<{ url: string; authorization?: string }> = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? "", authorization: req.headers.authorization });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      `data: ${JSON.stringify({
        id: "1",
        choices: [{ index: 0, delta: { role: "assistant", content: "Hello" }, finish_reason: null }],
      })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({
        id: "1",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      })}\n\n`,
    );
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  world.endpointServer = server;
  world.endpointPort = (server.address() as { port: number }).port;
  world.endpointRequests = requests;
}

function validModelsJson(world: ProviderWorld, id = "custom"): string {
  return JSON.stringify(
    {
      providers: {
        [id]: {
          name: "Local gateway",
          baseUrl: `http://127.0.0.1:${world.endpointPort}/v1`,
          api: "openai-completions",
          models: [{ id: "test-model", contextWindow: 32768, maxTokens: 1024 }],
        },
      },
    },
    null,
    2,
  );
}

async function runtimeOf(world: ProviderWorld): Promise<RuntimeLike> {
  // Single-flight: cache the creation promise, not the runtime. Two callers
  // can arrive while `ModelRuntime.create` is still pending (the settings
  // panel's fire-and-forget refreshModels races the import's first use), and
  // check-then-await built two runtimes whose last writer won `world.runtime` —
  // the Then step then saw the stale instance created before the import's
  // refresh, and getAvailable("custom") came back empty. One runtime per
  // scenario, shared by every caller, matches the real worker (FR-PROVIDER-01).
  if (!world.runtimePromise) {
    world.runtimePromise = createRuntime(world);
  }
  const real = await world.runtimePromise;
  // Doubles are views over the shared runtime, decided per call so a flag set
  // after creation still applies (the import runs after the panel opens).
  if (world.dropProviderAfterImport) return wrapDroppingRuntime(real);
  if (world.noModelsForProvider) return wrapEmptyRuntime(real);
  return real;
}

async function createRuntime(world: ProviderWorld): Promise<RuntimeLike> {
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const real = await ModelRuntime.create({
    authPath: world.authPath,
    modelsPath: world.modelsPath,
    modelsStorePath: join(world.configDir!, "models-store.json"),
    allowModelNetwork: false,
  });
  world.runtime = real as unknown as RuntimeLike;
  return real as unknown as RuntimeLike;
}

export { runtimeOf };
export type { RuntimeLike };

/** Runtime double for the "runtime drops the provider" scenario. */
function wrapDroppingRuntime(real: unknown): RuntimeLike {
  const base = real as RuntimeLike;
  return {
    refresh: base.refresh.bind(real),
    getError: () => "Provider 'custom' was dropped: malformed provider config",
    getProviders: () => [],
    getAvailable: async () => [],
  };
}

/** Runtime double for "the runtime lists no models" (FR-PROVIDER-02). */
function wrapEmptyRuntime(real: unknown): RuntimeLike {
  const base = real as RuntimeLike;
  return {
    refresh: base.refresh.bind(real),
    getError: base.getError.bind(real),
    getProviders: base.getProviders.bind(real),
    getAvailable: async () => [],
  };
}

/** The import path every When shares: real backend, temp paths, real runtime. */
// Imported lazily so the scenarios run and fail on the missing behaviour
// (the module arrives with the feat commit), instead of the whole step file
// failing to load and proving nothing.
type ImportFn = (
  raw: string,
  options: {
    token?: string;
    modelsPath?: string;
    authPath?: string;
    runtime?: RuntimeLike;
  },
) => Promise<CustomProviderImportResult>;

async function importFn(): Promise<ImportFn> {
  const mod = await import("../../backends/custom-providers");
  return mod.importCustomProvidersFile as ImportFn;
}

async function importInWorld(world: ProviderWorld): Promise<void> {
  const raw = readFileSync(world.sourcePath!, "utf8");
  world.lastImport = await (await importFn())(raw, {
    token: world.importToken,
    modelsPath: world.modelsPath,
    authPath: world.authPath,
    runtime: await runtimeOf(world),
  });
}

function importWorkerOverride(world: ProviderWorld) {
  return {
    async validateLocation() {
      return { status: "ok-new" as const };
    },
    async importCustomProviders(path: string, token?: string) {
      const raw = readFileSync(path, "utf8");
      return (await importFn())(raw, {
        token,
        modelsPath: world.modelsPath,
        authPath: world.authPath,
        runtime: await runtimeOf(world),
      });
    },
    // FR-PROVIDER-02: the wizard and Settings surfaces this file's scenarios
    // share must answer model and provider listings from the real backend,
    // not from the mock worker's curated catalog.
    async listModels(provider: string) {
      const { listModelsForProvider } = await import("../../backends/model-listing");
      return listModelsForProvider(await runtimeOf(world), provider as never);
    },
    async listProviders() {
      const { buildProviderList } = await import("../../backends/provider-list");
      return buildProviderList(
        { providers: [{ piProviderId: "anthropic", buddyProvider: "anthropic", hasAuth: true }] },
        { modelsPath: world.modelsPath },
      );
    },
  } as Record<string, unknown>;
}

After(function (this: ProviderWorld) {
  if (this.configDir) rmSync(this.configDir, { recursive: true, force: true });
  this.configDir = undefined;
  this.endpointServer?.close();
  this.endpointServer = undefined;
});

Given("a temp buddy config directory", function (this: ProviderWorld) {
  this.configDir = mkdtempSync(join(tmpdir(), "buddy-custom-provider-"));
  this.modelsPath = join(this.configDir, "models.json");
  this.authPath = join(this.configDir, "auth.json");
  this.sourcePath = join(this.configDir, "import.json");
});

Given("a models.json file defining provider {string} at a local test endpoint", async function (
  this: ProviderWorld,
  id: string,
) {
  await startEndpoint(this);
  writeFileSync(this.sourcePath!, validModelsJson(this, id));
});

Given("the general settings panel is open", async function (this: ProviderWorld) {
  const world = this;
  const { createSettingsController } = await import("../../src/lib/settings-controller");
  const worker = buildMockWorker(importWorkerOverride(world));
  this.settings = createSettingsController({
    worker,
    getConfig: () => ({
      rootDir: join(world.configDir!, "buddy"),
      provider: "anthropic",
      model: "claude-sonnet-5",
      language: "en",
    }),
    onConfigChange: () => {},
    version: "0.1.0",
  });
  this.settings.openSettings();
  await new Promise((r) => setTimeout(r, 0));
});

Given("the setup wizard is on the provider step with a custom API path", async function (this: ProviderWorld) {
  const world = this;
  await advanceToProviderStep(
    wizardOf(this, () => importWorkerOverride(world)),
    join(this.configDir!, "buddy"),
  );
});

Given("the buddy models file already defines provider {string}", function (
  this: ProviderWorld,
  id: string,
) {
  writeFileSync(
    this.modelsPath!,
    JSON.stringify({
      providers: {
        [id]: {
          name: "Other",
          baseUrl: "https://other.example.com/v1",
          api: "anthropic-messages",
          apiKey: "user-own-key",
          models: [{ id: "other-model", contextWindow: 8192 }],
        },
      },
    }),
  );
});

Given("the user enters the token {string} with the import", function (
  this: ProviderWorld,
  token: string,
) {
  this.importToken = token;
});

Given("the model runtime drops the provider after the import", function (this: ProviderWorld) {
  this.dropProviderAfterImport = true;
});

When("the user imports the models.json file in settings", async function (this: ProviderWorld) {
  const controller = this.settings!;
  this.importOk = await controller.importCustomProviders(this.sourcePath!, this.importToken);
});

When("the user imports the models.json file in the wizard's custom API path", async function (
  this: ProviderWorld,
) {
  const controller = wizardOf(this, () => importWorkerOverride(this));
  this.importOk = await controller.importCustomProviders(this.sourcePath!, this.importToken);
});

When("the user imports a models.json file defining provider {string} again", async function (
  this: ProviderWorld,
  _id: string,
) {
  await importInWorld(this);
});

When(/^the user imports a models\.json file that (.+)$/, async function (
  this: ProviderWorld,
  problem: string,
) {
  const variant = INVALID_VARIANTS[problem];
  assert.ok(variant, `no variant registered for: ${problem}`);
  writeFileSync(this.sourcePath!, variant.content);
  await importInWorld(this);
  assert.ok(
    this.lastImport && this.lastImport.ok === false,
    `import of a file that ${problem} unexpectedly succeeded`,
  );
  assert.match(this.lastImport.error, variant.error);
});

Then("the import fails with an error naming the problem", function (this: ProviderWorld) {
  // The verdict and the error text were asserted by the When step that ran
  // the import; this step keeps the scenario readable at a glance.
  assert.ok(this.lastImport && this.lastImport.ok === false);
});

Then("nothing is written to the buddy models file", function (this: ProviderWorld) {
  assert.equal(statSync(this.modelsPath!, { throwIfNoEntry: false }), undefined);
});

Then("the import succeeds", function (this: ProviderWorld) {
  if (this.importOk !== undefined) assert.equal(this.importOk, true);
  if (this.lastImport) assert.equal(this.lastImport.ok, true);
});

Then("the provider is merged into the buddy models file", function (this: ProviderWorld) {
  const merged = JSON.parse(readFileSync(this.modelsPath!, "utf8"));
  const entry = merged.providers?.custom;
  assert.ok(entry, "provider custom missing from models.json");
  assert.equal(entry.baseUrl, `http://127.0.0.1:${this.endpointPort}/v1`);
  assert.equal(entry.api, "openai-completions");
  assert.equal(entry.models[0].id, "test-model");
  assert.equal(entry.models[0].contextWindow, 32768);
});

Then("the existing {string} entry is left alone", function (this: ProviderWorld, id: string) {
  const merged = JSON.parse(readFileSync(this.modelsPath!, "utf8"));
  assert.deepEqual(merged.providers[id], {
    name: "Other",
    baseUrl: "https://other.example.com/v1",
    api: "anthropic-messages",
    apiKey: "user-own-key",
    models: [{ id: "other-model", contextWindow: 8192 }],
  });
});

Then("the model runtime lists the provider and its models", async function (this: ProviderWorld) {
  const runtime = await runtimeOf(this);
  const available = await runtime.getAvailable("custom");
  assert.ok(available.some((m) => m.id === "test-model"));
});

Then("the wizard can proceed to the model step", function (this: ProviderWorld) {
  const controller = wizardOf(this, () => importWorkerOverride(this));
  assert.equal(controller.read(controller.authReady), true);
  assert.equal(controller.read(controller.canProceed), true);
  controller.next();
  assert.equal(controller.read(controller.step), "model");
});

Then("the token is stored in the auth file under the provider id", function (this: ProviderWorld) {
  const auth = JSON.parse(readFileSync(this.authPath!, "utf8"));
  assert.deepEqual(auth.custom, { type: "api_key", key: "gateway-token" });
});

Then("the auth file has restrictive permissions", function (this: ProviderWorld) {
  assert.equal(statSync(this.authPath!).mode & 0o777, 0o600);
});

Then("the merged provider entry carries a placeholder apiKey", function (this: ProviderWorld) {
  const merged = JSON.parse(readFileSync(this.modelsPath!, "utf8"));
  assert.equal(merged.providers.custom.apiKey, KEYLESS_PLACEHOLDER_API_KEY);
});

Then("nothing is stored in the buddy auth file", function (this: ProviderWorld) {
  // The runtime may legitimately create auth.json when it loads; the rule is
  // that Buddy never fabricates an *entry* for a keyless provider.
  if (statSync(this.authPath!, { throwIfNoEntry: false })) {
    const auth = JSON.parse(readFileSync(this.authPath!, "utf8"));
    assert.equal("custom" in auth, false);
  }
});

Then("the merged provider entry carries the local-server compat defaults", async function (
  this: ProviderWorld,
) {
  const merged = JSON.parse(readFileSync(this.modelsPath!, "utf8"));
  const { LOCAL_SERVER_COMPAT } = await import("../../backends/custom-providers");
  assert.deepEqual(merged.providers.custom.compat, LOCAL_SERVER_COMPAT);
});

Then("the import fails with the runtime's error", async function (this: ProviderWorld) {
  if (this.importOk !== undefined) assert.equal(this.importOk, false);
  if (this.lastImport) {
    assert.ok(this.lastImport.ok === false);
    assert.match(this.lastImport.error, /malformed provider config/);
  }
  if (this.settings) {
    const { get } = await import("svelte/store");
    assert.match(get(this.settings.customImportError) ?? "", /malformed provider config/);
  }
});

When("a session is started with the registered provider and model", async function (
  this: ProviderWorld,
) {
  const { createAgentSession, SessionManager } = await import("@earendil-works/pi-coding-agent");
  const runtime = await runtimeOf(this);
  const model = (await runtime.getAvailable("custom")).find((m) => m.id === "test-model");
  assert.ok(model, "registered model not available");
  const agentDir = join(this.configDir!, "agent");
  const { session } = await createAgentSession({
    cwd: this.configDir!,
    agentDir,
    sessionManager: SessionManager.create(this.configDir!, join(agentDir, "sessions")),
    modelRuntime: runtime as never,
    model: model as never,
    noTools: "all",
  });
  this.agentSession = session as AgentSessionLike;
});

When("the user sends a chat message", async function (this: ProviderWorld) {
  await this.agentSession!.prompt("Say hi", { streamingBehavior: "followUp" });
});

Then("an actual request reaches the endpoint", function (this: ProviderWorld) {
  const requests = this.endpointRequests ?? [];
  assert.ok(
    requests.some(
      (r) =>
        r.url.endsWith("/v1/chat/completions") && r.authorization === `Bearer ${KEYLESS_PLACEHOLDER_API_KEY}`,
    ),
    `no chat request reached the endpoint; saw: ${JSON.stringify(requests)}`,
  );
});
