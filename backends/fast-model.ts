// backends/fast-model.ts — Fast-tier model resolution for lightweight sessions.

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

import { fastModelForPiProvider } from "../shared/model-catalog";
import { readPiProvider, readPiSettings } from "../shared/pi-settings";

export type FastModelThinkingLevel = "off" | "minimal" | "low";

export type FastModelOptions = {
  model?: Awaited<ReturnType<ModelRuntime["getModel"]>>;
  thinkingLevel?: FastModelThinkingLevel;
};

type RuntimeModel = Awaited<ReturnType<ModelRuntime["getModel"]>>;

/**
 * Thinking level for a custom-provider model (FR-PROVIDER-04): "off",
 * falling back to "low" when the model's thinkingLevelMap maps it to null,
 * and to no override when neither is supported. A `null` in the map means
 * the model does not support that level; an absent key or a string means it
 * does (Pi's getSupportedThinkingLevels reads it the same way).
 */
function customThinkingLevel(model: RuntimeModel): FastModelThinkingLevel | undefined {
  const map = (model as { thinkingLevelMap?: Record<string, string | null> })
    .thinkingLevelMap;
  if (map?.off !== null) return "off";
  if (map?.low !== null) return "low";
  return undefined;
}

/** Resolve fast-tier model for maintenance, reflect, and wiki synthesis. */
export async function resolveFastTierModel(
  rootDir: string,
  modelRuntime: ModelRuntime,
  thinkingLevel: FastModelThinkingLevel = "off",
): Promise<FastModelOptions> {
  const provider = readPiProvider(rootDir);
  const fastId = fastModelForPiProvider(provider);
  if (!fastId) {
    // Custom provider (FR-PROVIDER-04): no curated fast model exists, so the
    // configured model is the fast tier — never "no model", which ended
    // reflect in reflect_error against a provider with no credential. The
    // level is always "off" here regardless of what the caller prefers for
    // cloud fast models: the fallback is thinking off, then low, then none.
    return configuredModelFor(provider, rootDir, modelRuntime);
  }
  let model = modelRuntime.getModel(provider, fastId);
  if (!model) {
    const available = await modelRuntime.getAvailable(provider);
    model = available.find((entry) => entry.id === fastId);
  }
  if (!model) return { thinkingLevel };
  return { model, thinkingLevel };
}

/** The configured model of a custom provider, with the thinking fallback. */
async function configuredModelFor(
  provider: string,
  rootDir: string,
  modelRuntime: ModelRuntime,
): Promise<FastModelOptions> {
  const configuredId = readPiSettings(rootDir)?.defaultModel;
  if (!configuredId) return { thinkingLevel: undefined };
  let model = modelRuntime.getModel(provider, configuredId);
  if (!model) {
    const available = await modelRuntime.getAvailable(provider);
    model = available.find((entry) => entry.id === configuredId);
  }
  if (!model) return { thinkingLevel: undefined };
  return { model, thinkingLevel: customThinkingLevel(model) };
}

/** Depth 1-2 consolidation: fast tier with thinking off (FR-CONSOL-15). */
export async function resolveDepthModel(
  depth: number,
  rootDir: string,
  modelRuntime: ModelRuntime,
): Promise<FastModelOptions | Record<string, never>> {
  if (depth > 2) return {};
  return resolveFastTierModel(rootDir, modelRuntime, "off");
}
