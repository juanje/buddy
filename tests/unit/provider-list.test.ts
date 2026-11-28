// tests/unit/provider-list.test.ts — FR-PROVIDER-02 the selectable provider
// list: authenticated cloud providers plus registered custom providers.
//
// The provider list is what the Settings dropdown is built from — not the
// model list — so a registered provider appears even when its models cannot
// be listed (FR-SETTINGS-03's known defect).

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  listRegisteredCustomProviders,
} from "../../backends/custom-providers";
import { buildProviderList } from "../../backends/provider-list";
import type { AuthStatusResult } from "../../shared/api";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function modelsPath(): string {
  dir ??= mkdtempSync(join(tmpdir(), "buddy-provider-list-"));
  return join(dir, "models.json");
}

function authStatus(overrides: Array<Partial<AuthStatusResult["providers"][number]>>): AuthStatusResult {
  return {
    providers: overrides.map((p, i) => ({
      piProviderId: p.piProviderId ?? `pi-${i}`,
      buddyProvider: p.buddyProvider ?? "anthropic",
      hasAuth: p.hasAuth ?? true,
    })),
  };
}

describe("listRegisteredCustomProviders", () => {
  it("lists the providers in models.json with their names", () => {
    const path = modelsPath();
    writeFileSync(
      path,
      JSON.stringify({
        providers: {
          enmaas: { name: "enMAAS", baseUrl: "https://gw.example/v1", api: "openai-completions", models: [] },
          "bare-id": { baseUrl: "https://bare.example/v1", api: "openai-responses", models: [] },
        },
      }),
    );
    expect(listRegisteredCustomProviders(path)).toEqual([
      { id: "enmaas", name: "enMAAS" },
      { id: "bare-id", name: undefined },
    ]);
  });

  it("returns nothing when the file is missing or unreadable", () => {
    expect(listRegisteredCustomProviders(join(modelsPath(), "does-not-exist.json"))).toEqual([]);
  });

  it("never lists a provider id that collides with a Pi built-in", () => {
    const path = modelsPath();
    writeFileSync(
      path,
      JSON.stringify({
        providers: {
          // A hand edit could reintroduce a built-in id; the dropdown must
          // not offer it as a custom provider.
          openai: { baseUrl: "https://gw.example/v1", api: "openai-completions", models: [] },
          enmaas: { name: "enMAAS", baseUrl: "https://gw.example/v1", api: "openai-completions", models: [] },
        },
      }),
    );
    expect(listRegisteredCustomProviders(path)).toEqual([{ id: "enmaas", name: "enMAAS" }]);
  });
});

describe("buildProviderList", () => {
  it("merges authenticated cloud providers with registered custom providers", () => {
    const path = modelsPath();
    writeFileSync(
      path,
      JSON.stringify({
        providers: {
          enmaas: { name: "enMAAS", baseUrl: "https://gw.example/v1", api: "openai-completions", models: [] },
        },
      }),
    );
    const list = buildProviderList(
      authStatus([
        { buddyProvider: "anthropic", hasAuth: true },
        { buddyProvider: "openai", hasAuth: false },
      ]),
      { modelsPath: path },
    );
    expect(list.providers).toEqual([
      { id: "anthropic", kind: "cloud", hasAuth: true },
      { id: "enmaas", label: "enMAAS", kind: "custom", hasAuth: true },
    ]);
  });

  it("lists a registered custom provider even when no cloud provider is authenticated", () => {
    const path = modelsPath();
    writeFileSync(
      path,
      JSON.stringify({
        providers: {
          enmaas: { baseUrl: "https://gw.example/v1", api: "openai-completions", models: [] },
        },
      }),
    );
    const list = buildProviderList(authStatus([{ buddyProvider: "anthropic", hasAuth: false }]), {
      modelsPath: path,
    });
    expect(list.providers.map((p) => p.id)).toEqual(["enmaas"]);
    expect(list.providers[0].label).toBe("enmaas");
  });

  it("does not duplicate a custom provider that auth status also reports as authenticated", () => {
    // FR-PROVIDER-05 made buildAuthStatus include custom providers with
    // hasAuth: true. The Settings dropdown renders a keyed each — a
    // duplicated id throws at render time and takes the whole modal down,
    // so the list must carry each provider exactly once. Found live: a real
    // enmaas setup rendered no dropdown, no add-provider and no import
    // block at all.
    const path = modelsPath();
    writeFileSync(
      path,
      JSON.stringify({
        providers: {
          enmaas: { name: "enMAAS", baseUrl: "https://gw.example/v1", api: "openai-completions", models: [] },
        },
      }),
    );
    const list = buildProviderList(
      authStatus([
        { buddyProvider: "anthropic", hasAuth: true },
        { buddyProvider: "enmaas", hasAuth: true },
      ]),
      { modelsPath: path },
    );
    expect(list.providers).toEqual([
      { id: "anthropic", kind: "cloud", hasAuth: true },
      { id: "enmaas", label: "enMAAS", kind: "custom", hasAuth: true },
    ]);
  });
});
