// tests/unit/fast-model.test.ts — fast-tier lookup uses Buddy catalog via Pi ids.

import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

import { resolveDepthModel, resolveFastTierModel } from "../../backends/fast-model";
import { writePiSettings } from "../../shared/pi-settings";

interface RuntimeModel {
  id: string;
  provider: string;
  thinkingLevelMap?: Partial<Record<string, string | null>>;
}

function runtimeWith(models: RuntimeModel[]): ModelRuntime {
  return {
    getModel: (provider: string, id: string) =>
      models.find((m) => m.provider === provider && m.id === id),
    getAvailable: async (provider?: string) =>
      models.filter((m) => !provider || m.provider === provider),
  } as unknown as ModelRuntime;
}

describe("resolveFastTierModel", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function instance(provider: "openai" | "anthropic", model: string): string {
    const root = mkdtempSync(join(tmpdir(), "fast-model-"));
    dirs.push(root);
    writePiSettings(root, { provider, model });
    return root;
  }

  it("resolves openai-codex settings to GPT-5.6 Luna", async () => {
    const root = instance("openai", "gpt-5.6-terra");
    const result = await resolveFastTierModel(
      root,
      runtimeWith([
        { id: "gpt-5.6-luna", provider: "openai-codex" },
        { id: "gpt-5.6-terra", provider: "openai-codex" },
        { id: "gpt-5.3-codex-spark", provider: "openai-codex" },
      ]),
    );
    expect(result.model?.id).toBe("gpt-5.6-luna");
    expect(result.thinkingLevel).toBe("off");
  });

  it("still resolves anthropic to Haiku (Pi id equals Buddy id)", async () => {
    const root = instance("anthropic", "claude-sonnet-5");
    const result = await resolveFastTierModel(
      root,
      runtimeWith([
        { id: "claude-haiku-4-5", provider: "anthropic" },
        { id: "claude-sonnet-5", provider: "anthropic" },
      ]),
      "minimal",
    );
    expect(result.model?.id).toBe("claude-haiku-4-5");
    expect(result.thinkingLevel).toBe("minimal");
  });

  it("keeps thinkingLevel and skips model when the fast id is not in the runtime", async () => {
    const root = instance("openai", "gpt-5.6-luna");
    const result = await resolveFastTierModel(
      root,
      runtimeWith([{ id: "gpt-5.3-codex-spark", provider: "openai-codex" }]),
    );
    expect(result.model).toBeUndefined();
    expect(result.thinkingLevel).toBe("off");
  });
});

describe("resolveFastTierModel on a custom provider (FR-PROVIDER-04)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function customInstance(): string {
    const root = mkdtempSync(join(tmpdir(), "fast-model-custom-"));
    dirs.push(root);
    writePiSettings(root, { provider: "custom", model: "gateway-model" });
    return root;
  }

  const runtime = (thinkingLevelMap?: RuntimeModel["thinkingLevelMap"]) =>
    runtimeWith([{ id: "gateway-model", provider: "custom", thinkingLevelMap }]);

  it("resolves to the configured model with thinking off", async () => {
    const result = await resolveFastTierModel(customInstance(), runtime());
    expect(result.model?.id).toBe("gateway-model");
    expect(result.model?.provider).toBe("custom");
    expect(result.thinkingLevel).toBe("off");
  });

  it("falls back to low when the thinkingLevelMap maps off to null", async () => {
    const result = await resolveFastTierModel(
      customInstance(),
      runtime({ off: null, low: "low" }),
    );
    expect(result.model?.id).toBe("gateway-model");
    expect(result.thinkingLevel).toBe("low");
  });

  it("sets no thinking override when neither off nor low is supported", async () => {
    const result = await resolveFastTierModel(
      customInstance(),
      runtime({ off: null, low: null }),
    );
    expect(result.model?.id).toBe("gateway-model");
    expect(result.thinkingLevel).toBeUndefined();
  });

  it("resolves to thinking off even when the caller prefers minimal", async () => {
    const result = await resolveFastTierModel(customInstance(), runtime(), "minimal");
    expect(result.model?.id).toBe("gateway-model");
    expect(result.thinkingLevel).toBe("off");
  });
});

describe("resolveDepthModel on a custom provider (FR-PROVIDER-04)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function customInstance(): string {
    const root = mkdtempSync(join(tmpdir(), "depth-model-custom-"));
    dirs.push(root);
    writePiSettings(root, { provider: "custom", model: "gateway-model" });
    return root;
  }

  const runtime = runtimeWith([{ id: "gateway-model", provider: "custom" }]);

  it("uses the configured model with thinking off at depths 1 and 2", async () => {
    const root = customInstance();
    for (const depth of [1, 2]) {
      const result = await resolveDepthModel(depth, root, runtime);
      expect(result).toEqual({ model: runtime.getModel("custom", "gateway-model"), thinkingLevel: "off" });
    }
  });

  it("leaves depth 3 on the configured model with default thinking", async () => {
    const result = await resolveDepthModel(3, customInstance(), runtime);
    expect(result).toEqual({});
  });
});

describe("resolveDepthModel (FR-CONSOL-15)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function anthropicInstance(): string {
    const root = mkdtempSync(join(tmpdir(), "depth-model-"));
    dirs.push(root);
    writePiSettings(root, { provider: "anthropic", model: "claude-sonnet-5" });
    return root;
  }

  const runtime = runtimeWith([
    { id: "claude-haiku-4-5", provider: "anthropic" },
    { id: "claude-sonnet-5", provider: "anthropic" },
  ]);

  it("uses the fast tier with thinking off at depths 1 and 2", async () => {
    const root = anthropicInstance();
    for (const depth of [1, 2]) {
      const result = await resolveDepthModel(depth, root, runtime);
      expect(result.model?.id).toBe("claude-haiku-4-5");
      expect(result.thinkingLevel).toBe("off");
    }
  });

  it("leaves depth 3 on the configured model with default thinking", async () => {
    const result = await resolveDepthModel(3, anthropicInstance(), runtime);
    expect(result).toEqual({});
  });
});
