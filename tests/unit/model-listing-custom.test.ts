// tests/unit/model-listing-custom.test.ts — FR-PROVIDER-02 model listing for
// custom providers: from ~/.buddy/models.json via the runtime, with no
// curated-catalog fallback. For a custom provider getAvailable() is pure
// local config — no network call — so an empty answer is the truth, not a
// reason to invent a catalog.

import { describe, expect, it } from "vitest";

import { listModelsForProvider } from "../../backends/model-listing";

/** Runtime double: records the provider id it was asked for. */
function makeRuntime(models: Record<string, Array<{ id: string; name?: string }>>) {
  const asked: string[] = [];
  return {
    asked,
    async getAvailable(providerId?: string) {
      asked.push(providerId ?? "<undefined>");
      return models[providerId ?? ""] ?? [];
    },
  };
}

describe("listModelsForProvider with a custom provider id", () => {
  it("asks the runtime for the provider id as-is and lists its models", async () => {
    const runtime = makeRuntime({
      enmaas: [{ id: "test-model", name: "Test Model" }],
    });
    const models = await listModelsForProvider(runtime, "enmaas");
    expect(runtime.asked).toEqual(["enmaas"]);
    expect(models).toEqual([
      { id: "test-model", label: "Test Model", provider: "enmaas", recommended: false },
    ]);
  });

  it("falls back to the model id as label when the entry has no name", async () => {
    const runtime = makeRuntime({ enmaas: [{ id: "test-model" }] });
    const models = await listModelsForProvider(runtime, "enmaas");
    expect(models[0].label).toBe("test-model");
  });

  it("returns an empty list when the runtime has no models, with no curated fallback", async () => {
    const runtime = makeRuntime({});
    const models = await listModelsForProvider(runtime, "enmaas");
    expect(models).toEqual([]);
  });

  it("still falls back to the curated catalog for a cloud provider", async () => {
    // The contrast that pins the rule: the catalog exists for cloud ids and
    // is used when the live list is empty; for a custom id it must not be.
    const runtime = makeRuntime({});
    const models = await listModelsForProvider(runtime, "anthropic");
    expect(models.length).toBeGreaterThan(0);
  });
});
