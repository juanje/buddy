// tests/steps/provider-selection.steps.ts — FR-PROVIDER-02 provider and
// model selection with dynamic provider ids.
//
// The provider id "enmaas" is deliberately not one of Buddy's cloud ids and
// not the legacy "custom": the FR exists because a closed union of provider
// ids failed in the wild exactly there. Everything runs against the real
// backend on a temp config directory; only the transport is a mock.

import { Given, Then, When } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { get } from "svelte/store";

import type {
  CustomProviderImportResult,
  ModelInfo,
  ProviderListResult,
  SetupConfig,
} from "../../shared/api";
import type { SettingsController } from "../../src/lib/settings-controller";
import type { SetupController } from "../../src/lib/setup-controller";
import { buildMockWorker } from "../support/settings-fixtures";
import {
  advanceToLocationStep,
  advanceToProviderStep,
  assertWizardStep,
} from "../support/setup-wizard-helpers";
import { wizardOf } from "../support/setup-wizard-factory";
import type { BuddyWorld } from "../support/world";
import { runtimeOf, type RuntimeLike } from "./custom-provider.steps";

interface SelectionWorld extends BuddyWorld {
  configDir?: string;
  modelsPath?: string;
  authPath?: string;
  sourcePath?: string;
  runtime?: RuntimeLike;
  noModelsForProvider?: boolean;
  settings?: SettingsController;
  wizard?: SetupController;
  runSetupConfigs?: SetupConfig[];
  changeModelCalls?: Array<{ provider: string; model: string }>;
  adopted?: string;
  importResult?: CustomProviderImportResult;
  /** validateLocation answers "existing-buddy" with these settings. */
  existingBuddySettings?: { provider: string; model: string };
}

/** The mock auth status the provider list is built from: anthropic signed in. */
const AUTHED_ANTHROPIC = {
  providers: [{ piProviderId: "anthropic", buddyProvider: "anthropic", hasAuth: true }],
};

/**
 * Worker override routing every provider surface to the real backend on the
 * world's temp paths: import, model listing and the provider list.
 */
function backendOverride(world: SelectionWorld): Record<string, unknown> {
  return {
    async validateLocation() {
      return world.existingBuddySettings
        ? { status: "existing-buddy" as const, buddySettings: world.existingBuddySettings }
        : { status: "ok-new" as const };
    },
    async importCustomProviders(path: string, token?: string) {
      const raw = readFileSync(path, "utf8");
      const { importCustomProvidersFile } = await import("../../backends/custom-providers");
      const result = await importCustomProvidersFile(raw, {
        token,
        modelsPath: world.modelsPath,
        authPath: world.authPath,
        runtime: await runtimeOf(world as never),
      });
      world.importResult = result;
      return result;
    },
    async listModels(provider: string): Promise<ModelInfo[]> {
      const { listModelsForProvider } = await import("../../backends/model-listing");
      return listModelsForProvider(await runtimeOf(world as never), provider as never);
    },
    async getAuthStatus() {
      return AUTHED_ANTHROPIC;
    },
    async listProviders(): Promise<ProviderListResult> {
      const { buildProviderList } = await import("../../backends/provider-list");
      return buildProviderList(AUTHED_ANTHROPIC, { modelsPath: world.modelsPath });
    },
    async runSetup(config: SetupConfig) {
      world.runSetupConfigs!.push(config);
    },
    async changeModel(provider: string, model: string) {
      world.changeModelCalls!.push({ provider, model });
    },
  };
}

function wizard(world: SelectionWorld): SetupController {
  return wizardOf(world as never, () => backendOverride(world) as never);
}

Given("the setup wizard is on the model step with provider {string}", async function (
  this: SelectionWorld,
  provider: string,
) {
  const controller = wizard(this);
  await advanceToProviderStep(controller, join(this.configDir!, "buddy"));
  controller.selectProvider(provider as never);
  controller.next();
  assertWizardStep(controller, "model");
});

Given("the general settings panel is wired to the provider backend", async function (
  this: SelectionWorld,
) {
  this.changeModelCalls = [];
  const { createSettingsController } = await import("../../src/lib/settings-controller");
  this.settings = createSettingsController({
    worker: buildMockWorker(backendOverride(this) as never),
    getConfig: () => ({
      rootDir: join(this.configDir!, "buddy"),
      provider: "anthropic",
      model: "claude-sonnet-5",
      language: "en",
    }),
    onConfigChange: () => {},
    version: "0.1.0",
  });
  await openAndSettle(this.settings);
});

/**
 * Open the panel and wait for its model/provider refresh to finish. The
 * refresh talks to the real backend, and creating the ModelRuntime takes
 * longer than one macrotask — reading the stores after a single tick would
 * see the previous refresh's answers.
 */
async function openAndSettle(controller: SettingsController): Promise<void> {
  controller.openSettings();
  for (let i = 0; i < 500 && get(controller.loadingModels); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  await new Promise((r) => setTimeout(r, 0));
}

Given("the provider {string} is registered", async function (this: SelectionWorld, id: string) {
  assert.ok(this.sourcePath, "no models.json source in the world");
  const raw = readFileSync(this.sourcePath, "utf8");
  const { importCustomProvidersFile } = await import("../../backends/custom-providers");
  const result = await importCustomProvidersFile(raw, {
    modelsPath: this.modelsPath,
    authPath: this.authPath,
    runtime: await runtimeOf(this as never),
  });
  assert.ok(result.ok, `registration failed: ${result.ok ? "" : result.error}`);
  assert.ok(result.providers.includes(id), `registered ids: ${result.providers.join(", ")}`);
});

Given("the model runtime lists no models for the provider", function (this: SelectionWorld) {
  this.noModelsForProvider = true;
  // runtimeOf applies the empty-listing wrapper per call from this flag; the
  // shared runtime itself stays alive so the import's refresh is not undone.
});

Given(
  "a buddy instance exists at the wizard location using provider {string} and model {string}",
  async function (this: SelectionWorld, provider: string, model: string) {
    this.existingBuddySettings = { provider, model };
    this.runSetupConfigs = [];
    const controller = wizard(this);
    await advanceToLocationStep(controller);
    await controller.pickLocation(join(this.configDir!, "buddy"));
    assert.equal(get(controller.locationCheck)?.status, "existing-buddy");
  },
);

When("the user selects the {string} provider in the wizard", function (
  this: SelectionWorld,
  id: string,
) {
  wizard(this).selectProvider(id as never);
});

When("the wizard loads the model list", async function (this: SelectionWorld) {
  await wizard(this).loadModels();
});

When("the user finishes the wizard", async function (this: SelectionWorld) {
  this.runSetupConfigs = this.runSetupConfigs ?? [];
  await wizard(this).finishSetup();
});

When("the user reopens the settings panel", async function (this: SelectionWorld) {
  const controller = this.settings!;
  controller.closeSettings();
  await openAndSettle(controller);
});

When(
  "the user switches the settings provider to {string} and model {string}",
  async function (this: SelectionWorld, provider: string, model: string) {
    await this.settings!.setModel(provider as never, model);
  },
);

When("the user imports the existing buddy instance", async function (this: SelectionWorld) {
  this.adopted = await wizard(this).importExisting();
});

Then("the wizard offers the imported provider for selection", function (this: SelectionWorld) {
  const options = get(wizard(this).customProviders);
  assert.ok(
    options.some((p) => p.id === "enmaas"),
    `imported provider not offered; options: ${JSON.stringify(options)}`,
  );
});

Then("the model step lists the provider's models from models.json", async function (
  this: SelectionWorld,
) {
  const controller = wizard(this);
  await controller.loadModels();
  const models = get(controller.availableModels);
  assert.ok(
    models.some((m) => m.id === "test-model" && m.provider === "enmaas"),
    `models from models.json not listed; saw: ${JSON.stringify(models)}`,
  );
});

Then("the wizard accepts the model id", function (this: SelectionWorld) {
  const controller = wizard(this);
  assert.equal(controller.read(controller.model), "not-in-the-list");
  assert.equal(controller.read(controller.canProceed), true);
});

Then("the finished setup config carries provider {string} and model {string}", function (
  this: SelectionWorld,
  provider: string,
  model: string,
) {
  assert.equal(get(wizard(this).completed), true);
  const config = this.runSetupConfigs?.[0];
  assert.ok(config, "runSetup was never called");
  assert.equal(config.provider, provider);
  assert.equal(config.model, model);
});

Then("the provider dropdown lists the authenticated cloud providers", function (
  this: SelectionWorld,
) {
  const options = get(this.settings!.providerOptions);
  assert.ok(
    options.some((p) => p.id === "anthropic" && p.kind === "cloud"),
    `cloud providers missing from the dropdown; options: ${JSON.stringify(options)}`,
  );
});

Then("the provider dropdown lists the custom provider {string}", function (
  this: SelectionWorld,
  id: string,
) {
  const options = get(this.settings!.providerOptions);
  const entry = options.find((p) => p.id === id);
  assert.ok(entry, `custom provider ${id} missing; options: ${JSON.stringify(options)}`);
  assert.equal(entry.kind, "custom");
  assert.equal(entry.label, "Local gateway");
});

Then("the settings model list includes the provider's models from models.json", function (
  this: SelectionWorld,
) {
  const models = get(this.settings!.models);
  assert.ok(
    models.some((m) => m.id === "test-model" && m.provider === "enmaas"),
    `models from models.json not in the settings list; saw: ${JSON.stringify(models)}`,
  );
});

Then("the model switch is sent to the worker with provider {string}", function (
  this: SelectionWorld,
  provider: string,
) {
  assert.ok(
    this.changeModelCalls?.some((c) => c.provider === provider && c.model === "test-model"),
    `changeModel calls: ${JSON.stringify(this.changeModelCalls)}`,
  );
});

Then("the last selected model for {string} is remembered", function (this: SelectionWorld, id: string) {
  assert.equal(this.settings!.getLastModelForProvider(id as never), "test-model");
  assert.equal(get(this.settings!.config).model, "test-model");
});

Then("the wizard adopts the instance without asking for a provider", function (this: SelectionWorld) {
  assert.equal(this.adopted, "adopted");
  const config = this.runSetupConfigs?.[0];
  assert.ok(config, "runSetup was never called");
  assert.equal(config.provider, "enmaas");
  assert.equal(config.model, "test-model");
  assert.notEqual(get(wizard(this).step), "provider");
});
