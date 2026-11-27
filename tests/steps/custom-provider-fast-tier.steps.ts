// tests/steps/custom-provider-fast-tier.steps.ts — FR-PROVIDER-04 fast-tier
// fallback for custom providers.
//
// Runs against the real resolvers (resolveFastTierModel, resolveDepthModel)
// on a temp instance whose .pi/settings.json points at a custom provider; the
// only fake is the ModelRuntime double listing the configured model.

import { After, Given, Then, When } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

import {
  resolveDepthModel,
  resolveFastTierModel,
  type FastModelOptions,
} from "../../backends/fast-model";
import { writePiSettings } from "../../shared/pi-settings";
import type { BuddyWorld } from "../support/world";

interface FastTierWorld extends BuddyWorld {
  fastTierTmpDir?: string;
  configuredModelId?: string;
  modelThinkingLevelMap?: Partial<Record<string, string | null>>;
  resolved?: FastModelOptions | Record<string, never>;
}

interface RuntimeModel {
  id: string;
  provider: string;
  thinkingLevelMap?: Partial<Record<string, string | null>>;
}

function runtimeDouble(world: FastTierWorld, configuredId: string): ModelRuntime {
  const models: RuntimeModel[] = [
    {
      id: configuredId,
      provider: "custom",
      thinkingLevelMap: world.modelThinkingLevelMap,
    },
  ];
  return {
    getModel: (provider: string, id: string) =>
      models.find((m) => m.provider === provider && m.id === id),
    getAvailable: async (provider?: string) =>
      models.filter((m) => !provider || m.provider === provider),
  } as unknown as ModelRuntime;
}

/** Model override is set when the resolved options carry a model. */
function resolvedModel(
  resolved: FastModelOptions | Record<string, never> | undefined,
): RuntimeModel | undefined {
  if (!resolved || !("model" in resolved)) return undefined;
  return resolved.model as RuntimeModel | undefined;
}

/** Thinking override: the level, or undefined when none is set. */
function resolvedThinking(
  resolved: FastModelOptions | Record<string, never> | undefined,
): string | undefined {
  if (!resolved || !("thinkingLevel" in resolved)) return undefined;
  return resolved.thinkingLevel;
}

After(function (this: FastTierWorld) {
  if (this.fastTierTmpDir) rmSync(this.fastTierTmpDir, { recursive: true, force: true });
  this.fastTierTmpDir = undefined;
});

Given(
  "a temp instance whose active provider is the custom provider {string}",
  function (this: FastTierWorld, _providerId: string) {
    this.fastTierTmpDir = mkdtempSync(join(tmpdir(), "buddy-fast-tier-bdd-"));
  },
);

Given(
  "the runtime lists model {string} for provider {string} as the configured model",
  function (this: FastTierWorld, modelId: string, _providerId: string) {
    assert.ok(this.fastTierTmpDir, "background must create the temp instance first");
    writePiSettings(this.fastTierTmpDir, { provider: "custom", model: modelId });
    this.configuredModelId = modelId;
  },
);

Given(
  "the model's thinkingLevelMap maps {string} to null",
  function (this: FastTierWorld, level: "off" | "low") {
    this.modelThinkingLevelMap = {
      ...(this.modelThinkingLevelMap ?? {}),
      [level]: null,
    };
  },
);

async function resolveFast(
  world: FastTierWorld,
  thinkingLevel: "off" | "minimal",
): Promise<void> {
  assert.ok(world.fastTierTmpDir && world.configuredModelId);
  world.resolved = await resolveFastTierModel(
    world.fastTierTmpDir,
    runtimeDouble(world, world.configuredModelId),
    thinkingLevel,
  );
}

When(
  "a fast-tier model is resolved for checkpoint reflect",
  async function (this: FastTierWorld) {
    await resolveFast(this, "minimal");
  },
);

When(
  "a fast-tier model is resolved for a compaction checkpoint",
  async function (this: FastTierWorld) {
    await resolveFast(this, "minimal");
  },
);

When(
  "the depth model is resolved for depth {int}",
  async function (this: FastTierWorld, depth: number) {
    assert.ok(this.fastTierTmpDir && this.configuredModelId);
    this.resolved = await resolveDepthModel(
      depth,
      this.fastTierTmpDir,
      runtimeDouble(this, this.configuredModelId),
    );
  },
);

Then(
  "it resolves to the configured model {string}",
  function (this: FastTierWorld, modelId: string) {
    const model = resolvedModel(this.resolved);
    assert.ok(model, "no model override was set");
    assert.equal(model.id, modelId);
    assert.equal(model.provider, "custom");
  },
);

Then("the thinking level is {string}", function (this: FastTierWorld, level: string) {
  assert.notEqual(resolvedThinking(this.resolved), undefined, "no thinking override was set");
  assert.equal(resolvedThinking(this.resolved), level);
});

Then("no thinking override is set", function (this: FastTierWorld) {
  assert.equal(resolvedThinking(this.resolved), undefined, "a thinking override was set");
});

Then("no model override is set", function (this: FastTierWorld) {
  assert.equal(resolvedModel(this.resolved), undefined);
});
