// tests/unit/setup-controller-custom.test.ts — FR-PROVIDER-02 the wizard
// accepts a custom provider id as-is: the imported provider is offered and
// selectable, its models load, and a free-form model id flows into the setup
// config untouched.

import { describe, expect, it } from "vitest";
import { get } from "svelte/store";

import { createSetupController, resolveImportProvider } from "../../src/lib/setup-controller";
import { makeSetupWorkerFake } from "../support/setup-worker-fake";
import type { ModelInfo, ProviderListResult, SetupConfig, SetupWorkerAPI } from "../../shared/api";

const ENMAAS_MODELS: ModelInfo[] = [{ id: "test-model", label: "Test Model", provider: "enmaas" }];

function providerList(): ProviderListResult {
  return {
    providers: [{ id: "enmaas", label: "Local gateway", kind: "custom", hasAuth: true }],
  };
}

function customWizard(overrides: Partial<SetupWorkerAPI> = {}) {
  const configs: SetupConfig[] = [];
  const wizard = createSetupController(
    makeSetupWorkerFake({
      validateLocation: async () => ({ status: "ok-new" }),
      importCustomProviders: async () => ({ ok: true, providers: ["enmaas"] }),
      listModels: async (provider) => (provider === "enmaas" ? ENMAAS_MODELS : []),
      listProviders: async () => providerList(),
      runSetup: async (config) => {
        configs.push(config);
      },
      ...overrides,
    }),
  );
  return { wizard, configs };
}

async function reachProviderStep(wizard: ReturnType<typeof createSetupController>) {
  wizard.selectLanguage("en");
  wizard.next();
  wizard.setPersonalization("Ada");
  wizard.next();
  await wizard.checkPrerequisites();
  wizard.next();
  await wizard.pickLocation("/tmp/buddy");
  wizard.next();
}

describe("wizard import selects the imported provider id", () => {
  it("offers the imported provider and selects it, ready to proceed", async () => {
    const { wizard } = customWizard();
    await reachProviderStep(wizard);
    const ok = await wizard.importCustomProviders("/tmp/models.json");
    expect(ok).toBe(true);
    expect(get(wizard.customProviders).map((p) => p.id)).toEqual(["enmaas"]);
    expect(get(wizard.provider)).toBe("enmaas");
    expect(get(wizard.authReady)).toBe(true);
    wizard.next();
    expect(get(wizard.step)).toBe("model");
  });

  it("lists the imported provider's models and accepts a free-form model id", async () => {
    const { wizard, configs } = customWizard();
    await reachProviderStep(wizard);
    await wizard.importCustomProviders("/tmp/models.json");
    wizard.next();
    await wizard.loadModels();
    expect(get(wizard.availableModels)).toEqual(ENMAAS_MODELS);
    wizard.selectModel("not-in-the-list");
    expect(get(wizard.canProceed)).toBe(true);
    await wizard.finishSetup();
    expect(configs[0]).toMatchObject({ provider: "enmaas", model: "not-in-the-list" });
  });
});

describe("selectProvider with a custom provider id", () => {
  it("treats registration as authentication", async () => {
    const { wizard } = customWizard();
    await reachProviderStep(wizard);
    wizard.selectProvider("enmaas");
    expect(get(wizard.authReady)).toBe(true);
    expect(get(wizard.canProceed)).toBe(true);
  });
});

describe("resolveImportProvider", () => {
  it("maps Pi cloud ids, accepts a registered custom id and rejects an unregistered one", () => {
    expect(resolveImportProvider("openai-codex")).toBe("openai");
    expect(resolveImportProvider("anthropic")).toBe("anthropic");
    expect(resolveImportProvider("enmaas", new Set(["enmaas"]))).toBe("enmaas");
    expect(resolveImportProvider("enmaas")).toBeUndefined();
    expect(resolveImportProvider("enmaas", new Set(["other"]))).toBeUndefined();
  });
});
