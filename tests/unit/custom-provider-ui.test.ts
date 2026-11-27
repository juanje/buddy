// tests/unit/custom-provider-ui.test.ts — FR-PROVIDER-01 controller layer.
//
// The Settings and setup-wizard import paths: both delegate to
// worker.importCustomProviders and surface its verdict as state the view
// renders (an error string, or the "provider added" notice / wizard gate).

import { describe, expect, it } from "vitest";
import { get } from "svelte/store";

import type { SetupConfig } from "../../shared/api";
import { buildMockWorker } from "../support/settings-fixtures";
import { makeSetupWorkerFake } from "../support/setup-worker-fake";
import { createSettingsController } from "../../src/lib/settings-controller";
import { createSetupController } from "../../src/lib/setup-controller";

const CONFIG: SetupConfig = {
  rootDir: "/tmp/buddy",
  provider: "anthropic",
  model: "claude-sonnet-5",
  language: "en",
};

describe("settings controller custom provider import (FR-PROVIDER-01)", () => {
  it("reports success and refreshes the model list", async () => {
    const importCalls: Array<{ path: string; token?: string }> = [];
    const controller = createSettingsController({
      worker: buildMockWorker({
        importCustomProviders: async (path, token) => {
          importCalls.push({ path, token });
          return { ok: true, providers: ["custom"] };
        },
      }),
      getConfig: () => CONFIG,
      onConfigChange: () => {},
      version: "0.1.0-test",
    });
    controller.openSettings();
    await new Promise((r) => setTimeout(r, 0));

    const ok = await controller.importCustomProviders("/tmp/models.json", "tok");
    expect(ok).toBe(true);
    expect(importCalls).toEqual([{ path: "/tmp/models.json", token: "tok" }]);
    expect(get(controller.customImportError)).toBeUndefined();
  });

  it("surfaces the import error and keeps the panel usable", async () => {
    const controller = createSettingsController({
      worker: buildMockWorker({
        importCustomProviders: async () => ({ ok: false, error: "Provider \"custom\" has no baseUrl." }),
      }),
      getConfig: () => CONFIG,
      onConfigChange: () => {},
      version: "0.1.0-test",
    });
    controller.openSettings();
    await new Promise((r) => setTimeout(r, 0));

    const ok = await controller.importCustomProviders("/tmp/models.json");
    expect(ok).toBe(false);
    expect(get(controller.customImportError)).toMatch(/baseUrl/);
  });
});

describe("setup wizard custom provider import (FR-PROVIDER-01)", () => {
  async function wizardController(importResult: { ok: true; providers: string[] } | { ok: false; error: string }) {
    const controller = createSetupController(
      makeSetupWorkerFake({
        importCustomProviders: async () => importResult,
        validateLocation: async () => ({ status: "ok-new" as const }),
      }),
    );
    // Walk to the provider step the way the wizard does.
    controller.selectLanguage("en");
    controller.next(); // welcome
    controller.setPersonalization("Ana");
    controller.next(); // personalization → prerequisites
    await controller.checkPrerequisites();
    controller.next(); // prerequisites → location (git installed skips it)
    await controller.pickLocation("/tmp/buddy");
    controller.next(); // location → provider
    return controller;
  }

  it("marks the provider step ready after a successful import", async () => {
    const controller = await wizardController({ ok: true, providers: ["custom"] });
    await controller.importCustomProviders("/tmp/models.json");
    expect(get(controller.authReady)).toBe(true);
    expect(get(controller.customImportError)).toBeUndefined();
    expect(get(controller.canProceed)).toBe(true);
    controller.next();
    expect(get(controller.step)).toBe("model");
  });

  it("keeps the gate closed and shows the error when the import fails", async () => {
    const controller = await wizardController({ ok: false, error: "The file is not valid JSON." });
    await controller.importCustomProviders("/tmp/models.json");
    expect(get(controller.authReady)).toBe(false);
    expect(get(controller.customImportError)).toMatch(/valid JSON/);
    expect(get(controller.canProceed)).toBe(false);
  });
});
