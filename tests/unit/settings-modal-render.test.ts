// @vitest-environment jsdom
// tests/unit/settings-modal-render.test.ts — mount the real SettingsModal
// (FR-PROVIDER-02) with a stub controller, so a render-time crash (e.g. the
// duplicate keyed-each ids that took the whole modal down live) fails here
// instead of in the user's app.

import { mount, unmount } from "svelte";
import { get, writable } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";

import SettingsModal from "../../src/lib/SettingsModal.svelte";
import { setLocale, t } from "../../src/lib/i18n";
import type { SettingsController } from "../../src/lib/settings-controller";

// Minimal store-based stub matching the controller the modal consumes.
function stubController(overrides: {
  providerOptions?: Array<{ id: string; kind: "cloud" | "custom"; label?: string; hasAuth: boolean }>;
  unauthenticated?: string[];
  provider?: string;
  models?: Array<{ id: string; label: string; provider: string }>;
}): { controller: SettingsController; cleanup: () => void } {
  const stores = {
    open: writable(true),
    activeTab: writable("general" as const),
    config: writable({
      language: "es",
      provider: overrides.provider ?? "",
      model: "",
      rootDir: "/tmp/buddy",
      version: "test",
    }),
    models: writable(overrides.models ?? []),
    providerOptions: writable(overrides.providerOptions ?? []),
    loadingModels: writable(false),
    addingProvider: writable(false),
    authProvider: writable(undefined),
    authLoggingIn: writable(false),
    authError: writable(undefined),
    modelError: writable(undefined),
    authShowApiKey: writable(false),
    unauthenticatedProviders: writable(overrides.unauthenticated ?? []),
    reauthProviders: writable([]),
    providerAddedNotice: writable(false),
    customImportError: writable(undefined),
    customImporting: writable(false),
    usage: writable(undefined),
    usageLoading: writable(false),
    jiraConfig: writable({ url: "", email: "", token: "" }),
    jiraTesting: writable(false),
    jiraTestStatus: writable("idle" as const),
    jiraTestError: writable(undefined),
    jiraShowToken: writable(false),
    slackConfig: writable({ url: "", token: "" }),
    slackTesting: writable(false),
    slackTestStatus: writable("idle" as const),
    slackTestError: writable(undefined),
    slackShowToken: writable(false),
  };
  const noop = () => Promise.resolve() as Promise<void>;
  const controller = {
    ...stores,
    openSettings: noop,
    closeSettings: noop,
    setActiveTab: noop,
    setLanguage: noop,
    setModel: noop,
    getLastModelForProvider: () => undefined,
    startAddProvider: noop,
    selectAuthProvider: noop,
    setAuthShowApiKey: noop,
    submitAuthOAuth: noop,
    cancelAddProvider: noop,
    importCustomProviders: () => Promise.resolve(false),
    setJiraConfig: noop,
    testJira: noop,
    setSlackConfig: noop,
    testSlack: noop,
  } as unknown as SettingsController;
  return { controller, cleanup: () => stores.open.set(false) };
}

let mounted: Record<string, unknown> | undefined;

afterEach(() => {
  if (mounted) {
    unmount(mounted as never);
    mounted = undefined;
  }
});

describe("SettingsModal render", () => {
  it("renders the provider dropdown, the add-provider link and the custom-api block with a registered custom provider", () => {
    setLocale("es");
    const { controller } = stubController({
      providerOptions: [
        { id: "enmaas", kind: "custom", label: "enmaas", hasAuth: true },
        { id: "enmaas-openai", kind: "custom", label: "enmaas-openai", hasAuth: true },
        { id: "enmaas-anthropic", kind: "custom", label: "enmaas-anthropic", hasAuth: true },
      ],
      unauthenticated: ["openai", "anthropic", "google"],
      provider: "",
      models: [
        { id: "glm-5-3", label: "GLM 5.3", provider: "enmaas" },
        { id: "glm-5-3", label: "GLM 5.3", provider: "enmaas" },
      ],
    });
    mounted = mount(SettingsModal, {
      target: document.body,
      props: { controller },
    });
    const text = document.body.textContent ?? "";
    expect(text).toContain(get(t).settingsAddProvider);
    expect(text).toContain(get(t).customApiImport);
    const options = Array.from(document.querySelectorAll("select option"));
    expect(options.map((o) => o.textContent)).toContain("enmaas");
  });

  it("survives a duplicated provider id in the options (keyed each must not crash the modal)", () => {
    setLocale("es");
    const { controller } = stubController({
      providerOptions: [
        { id: "enmaas", kind: "cloud", hasAuth: true },
        { id: "enmaas", kind: "custom", label: "enmaas", hasAuth: true },
      ],
      unauthenticated: ["openai"],
      provider: "enmaas",
    });
    mounted = mount(SettingsModal, {
      target: document.body,
      props: { controller },
    });
    const text = document.body.textContent ?? "";
    expect(text).toContain(get(t).customApiImport);
  });
});
