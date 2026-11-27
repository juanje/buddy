// tests/unit/provider-id-flow.test.ts — FR-PROVIDER-02 the custom provider id
// is carried everywhere a Buddy provider id goes, as-is: provider mapping,
// .pi/settings.json and session model resolution.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { resolveSessionModel } from "../../backends/model-switch";
import { toPiProviderId } from "../../shared/provider-mapping";
import { writePiSettings } from "../../shared/pi-settings";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("toPiProviderId with a custom provider id", () => {
  it("returns the id as-is — it already is the Pi provider id", () => {
    expect(toPiProviderId("enmaas")).toBe("enmaas");
    expect(toPiProviderId("ollama-local")).toBe("ollama-local");
  });

  it("still maps the cloud providers, including the openai auth-type split", () => {
    expect(toPiProviderId("anthropic")).toBe("anthropic");
    expect(toPiProviderId("openai", "api_key")).toBe("openai");
    expect(toPiProviderId("openai")).toBe("openai-codex");
  });
});

describe("writePiSettings with a custom provider id", () => {
  it("writes the id as defaultProvider without translating it", () => {
    dir ??= mkdtempSync(join(tmpdir(), "buddy-pi-settings-"));
    const rootDir = join(dir, "buddy");
    writePiSettings(rootDir, { provider: "enmaas", model: "test-model" });
    const settings = JSON.parse(readFileSync(join(rootDir, ".pi", "settings.json"), "utf8"));
    expect(settings).toEqual({ defaultProvider: "enmaas", defaultModel: "test-model" });
  });
});

describe("resolveSessionModel with a custom provider id", () => {
  it("resolves the model from the runtime under the provider id as-is", async () => {
    const model = { id: "test-model", provider: "enmaas" };
    const runtime = {
      asked: [] as string[],
      getModel(providerId: string, modelId: string) {
        this.asked.push(`getModel:${providerId}`);
        return providerId === "enmaas" && modelId === "test-model" ? model : undefined;
      },
      async getAvailable(providerId?: string) {
        this.asked.push(`getAvailable:${providerId}`);
        return providerId === "enmaas" ? [model] : [];
      },
    };
    const resolved = await resolveSessionModel(runtime, "enmaas", "test-model");
    expect(resolved).toBe(model);
    expect(runtime.asked).toEqual(["getModel:enmaas"]);
  });
});
