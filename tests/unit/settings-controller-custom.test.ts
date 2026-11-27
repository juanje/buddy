// tests/unit/settings-controller-custom.test.ts — FR-PROVIDER-02 Settings
// with a custom provider: the dropdown options come from the provider list
// (not the model list), the custom provider's models are listed from
// models.json via the runtime, and the last model per custom provider is
// remembered.

import { describe, expect, it } from "vitest";
import { get } from "svelte/store";

import { createSettingsController, providerLabel } from "../../src/lib/settings-controller";
import { buildMockWorker, DEFAULT_TEST_CONFIG } from "../support/settings-fixtures";
import type { ModelInfo, ProviderListResult, SetupConfig } from "../../shared/api";
import type { SettingsWorkerAPI } from "../../src/lib/settings-controller";

const ENMAAS_MODELS: ModelInfo[] = [{ id: "test-model", label: "Test Model", provider: "enmaas" }];

interface CustomHarness {
  configs: SetupConfig[];
  changeModelCalls: Array<{ provider: string; model: string }>;
  listModelsResult: (provider: string) => ModelInfo[];
}

function customSettings(harness: CustomHarness) {
  const worker: SettingsWorkerAPI = buildMockWorker({
    listModels: async (provider) => harness.listModelsResult(provider),
    listProviders: async (): Promise<ProviderListResult> => ({
      providers: [
        { id: "anthropic", kind: "cloud", hasAuth: true },
        { id: "enmaas", label: "Local gateway", kind: "custom", hasAuth: true },
      ],
    }),
    changeModel: async (provider, model) => {
      harness.changeModelCalls.push({ provider, model });
    },
  });
  return createSettingsController({
    worker,
    getConfig: () => DEFAULT_TEST_CONFIG,
    onConfigChange: (config) => {
      harness.configs.push(config);
    },
    version: "0.1.0",
  });
}

async function openedSettings(harness: CustomHarness) {
  const controller = customSettings(harness);
  controller.openSettings();
  await new Promise((r) => setTimeout(r, 0));
  return controller;
}

describe("Settings provider options with a custom provider", () => {
  it("builds the dropdown from the provider list, with the custom provider's label", async () => {
    const controller = await openedSettings({
      configs: [],
      changeModelCalls: [],
      listModelsResult: (p) => (p === "enmaas" ? ENMAAS_MODELS : []),
    });
    expect(get(controller.providerOptions)).toEqual([
      { id: "anthropic", kind: "cloud", hasAuth: true },
      { id: "enmaas", label: "Local gateway", kind: "custom", hasAuth: true },
    ]);
  });

  it("still offers the custom provider when the runtime lists no models for it", async () => {
    const controller = await openedSettings({
      configs: [],
      changeModelCalls: [],
      listModelsResult: () => [],
    });
    expect(get(controller.providerOptions).map((p) => p.id)).toEqual(["anthropic", "enmaas"]);
    expect(get(controller.models).filter((m) => m.provider === "enmaas")).toEqual([]);
  });

  it("lists the custom provider's models from the runtime", async () => {
    const controller = await openedSettings({
      configs: [],
      changeModelCalls: [],
      listModelsResult: (p) => (p === "enmaas" ? ENMAAS_MODELS : []),
    });
    expect(get(controller.models)).toContainEqual(ENMAAS_MODELS[0]);
  });
});

describe("Settings model switch with a custom provider", () => {
  it("sends the custom provider id to the worker and remembers the model per provider", async () => {
    const harness: CustomHarness = {
      configs: [],
      changeModelCalls: [],
      listModelsResult: (p) => (p === "enmaas" ? ENMAAS_MODELS : []),
    };
    const controller = await openedSettings(harness);
    await controller.setModel("enmaas", "test-model");
    expect(harness.changeModelCalls).toEqual([{ provider: "enmaas", model: "test-model" }]);
    expect(controller.getLastModelForProvider("enmaas")).toBe("test-model");
    // modelByProvider records the custom id alongside the cloud providers'.
    const last = harness.configs[harness.configs.length - 1];
    expect(last.provider).toBe("enmaas");
    expect(last.modelByProvider?.["enmaas"]).toBe("test-model");
  });
});

describe("providerLabel with a custom provider id", () => {
  it("falls back to the id itself — the display name comes from the provider list", () => {
    const labels = {
      providerAnthropic: "Anthropic",
      providerOpenai: "OpenAI",
      providerGoogle: "Google",
    };
    expect(providerLabel("enmaas", labels)).toBe("enmaas");
    expect(providerLabel("anthropic", labels)).toBe("Anthropic");
  });
});
