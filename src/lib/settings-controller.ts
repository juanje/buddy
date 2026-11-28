// src/lib/settings-controller.ts — Settings modal state (FR-SETTINGS-02/03).

import { get, writable, type Readable, type Writable } from "svelte/store";

import type {
  AuthStatusResult,
  ConnectorConfig,
  CustomProviderImportResult,
  KeyCheck,
  ModelInfo,
  OAuthLoginResult,
  ProviderListEntry,
  ProviderListResult,
  SetupConfig,
  UsageReport,
} from "../../shared/api";
import { emptyJiraConfig, emptySlackConfig } from "../../shared/connector-types";
import { DEFAULT_MONTHLY_BUDGET } from "../../shared/defaults";
import { resolveJiraErrorSuggestion } from "../../shared/jira-error-suggestions";
import { resolveSlackErrorSuggestion } from "../../shared/slack-error-suggestions";
import { getLocale, setLocale, t, type AppLocale } from "./i18n";
import { isApiKeyOnlyProvider } from "./provider-setup";
import { jiraErrorMessagesFromLocale } from "../../backends/connectors/jira-result";
import { slackErrorMessagesFromLocale } from "../../backends/connectors/slack-result";

export interface SettingsWorkerAPI {
  updateConfig(patch: Partial<Pick<SetupConfig, "language" | "monthlyBudget">>): Promise<void>;
  changeModel(provider: SetupConfig["provider"], model: string): Promise<void>;
  listModels(provider: SetupConfig["provider"]): Promise<ModelInfo[]>;
  getAuthStatus(): Promise<AuthStatusResult>;
  loginOAuth(provider: SetupConfig["provider"]): Promise<OAuthLoginResult>;
  configureProviderKey(
    provider: SetupConfig["provider"],
    apiKey: string,
    baseUrl?: string,
  ): Promise<KeyCheck>;
  /** Import custom provider definitions from a models.json file (FR-PROVIDER-01). */
  importCustomProviders(modelsJsonPath: string, token?: string): Promise<CustomProviderImportResult>;
  /** The selectable provider list (FR-PROVIDER-02). */
  listProviders(): Promise<ProviderListResult>;
  getUsage(): Promise<UsageReport>;
  loadJiraConfig(): Promise<ConnectorConfig | undefined>;
  saveJiraConfig(config: ConnectorConfig): Promise<void>;
  testJiraConnection(config: ConnectorConfig): Promise<{ ok: boolean; error?: string }>;
  loadSlackConfig(): Promise<ConnectorConfig | undefined>;
  saveSlackConfig(config: ConnectorConfig): Promise<void>;
  testSlackConnection(config: ConnectorConfig): Promise<{ ok: boolean; error?: string }>;
}

export interface SettingsDisplayConfig {
  language: AppLocale;
  provider: SetupConfig["provider"];
  model: string;
  rootDir: string;
  version: string;
  monthlyBudget: number | null;
}

function formatUsd(amount: number): string {
  return amount.toFixed(2);
}

function resolveJiraTestError(error: string | undefined): string | undefined {
  if (!error) return undefined;
  const messages = jiraErrorMessagesFromLocale(get(t));
  return resolveJiraErrorSuggestion(error, messages);
}

function resolveSlackTestError(error: string | undefined): string | undefined {
  if (!error) return undefined;
  const messages = slackErrorMessagesFromLocale(get(t));
  return resolveSlackErrorSuggestion(error, messages);
}

export type SettingsProviderId = SetupConfig["provider"];

const ADD_PROVIDER_CANDIDATES: SettingsProviderId[] = ["openai", "anthropic", "google"];

export type SettingsTabId = "general" | "integrations";

export interface SettingsController {
  open: Readable<boolean>;
  activeTab: Readable<SettingsTabId>;
  config: Readable<SettingsDisplayConfig>;
  models: Readable<ModelInfo[]>;
  /** The dropdown options: authenticated cloud + registered custom providers (FR-PROVIDER-02). */
  providerOptions: Readable<ProviderListEntry[]>;
  loadingModels: Readable<boolean>;
  addingProvider: Readable<boolean>;
  authProvider: Readable<SettingsProviderId | undefined>;
  authLoggingIn: Readable<boolean>;
  authError: Readable<string | undefined>;
  modelError: Readable<string | undefined>;
  authShowApiKey: Readable<boolean>;
  unauthenticatedProviders: Readable<SettingsProviderId[]>;
  reauthProviders: Readable<SettingsProviderId[]>;
  providerAddedNotice: Readable<boolean>;
  /** Error text for a failed custom-provider import (FR-PROVIDER-01). */
  customImportError: Readable<string | undefined>;
  /** True while a custom-provider import is running (FR-PROVIDER-01). */
  customImporting: Readable<boolean>;
  usage: Readable<UsageReport | undefined>;
  usageLoading: Readable<boolean>;
  jiraConfig: Readable<ConnectorConfig>;
  jiraTesting: Readable<boolean>;
  jiraTestStatus: Readable<"idle" | "ok" | "error">;
  jiraTestError: Readable<string | undefined>;
  jiraShowToken: Readable<boolean>;
  slackConfig: Readable<ConnectorConfig>;
  slackTesting: Readable<boolean>;
  slackTestStatus: Readable<"idle" | "ok" | "error">;
  slackTestError: Readable<string | undefined>;
  slackShowSecrets: Readable<boolean>;
  openSettings(): void;
  closeSettings(): void;
  setActiveTab(tab: SettingsTabId): void;
  setLanguage(language: AppLocale): Promise<void>;
  setModel(provider: SettingsProviderId, model: string): Promise<void>;
  getLastModelForProvider(provider: SettingsProviderId): string | undefined;
  startAddProvider(preferred?: SettingsProviderId): void;
  cancelAddProvider(): void;
  selectAuthProvider(provider: SettingsProviderId): void;
  submitAuthOAuth(): Promise<void>;
  submitAuthApiKey(apiKey: string, baseUrl?: string): Promise<void>;
  setAuthShowApiKey(show: boolean): void;
  /** Import a models.json file as custom providers (FR-PROVIDER-01). */
  importCustomProviders(modelsJsonPath: string, token?: string): Promise<boolean>;
  setMonthlyBudget(amount: number | null): Promise<void>;
  loadJiraIntegration(): Promise<void>;
  saveJiraIntegration(config: ConnectorConfig): Promise<void>;
  testJiraIntegration(config: ConnectorConfig): Promise<void>;
  setJiraShowToken(show: boolean): void;
  loadSlackIntegration(): Promise<void>;
  saveSlackIntegration(config: ConnectorConfig): Promise<void>;
  testSlackIntegration(config: ConnectorConfig): Promise<void>;
  setSlackShowSecrets(show: boolean): void;
  formatCost(amount: number): string;
}

/**
 * Label for a provider id. Cloud providers get their localized name; a
 * custom provider's display name comes from the provider list, so here it
 * falls back to the id itself (FR-PROVIDER-02).
 */
export function providerLabel(
  provider: SetupConfig["provider"],
  labels: {
    providerAnthropic: string;
    providerOpenai: string;
    providerGoogle: string;
  },
): string {
  switch (provider) {
    case "anthropic":
      return labels.providerAnthropic;
    case "openai":
      return labels.providerOpenai;
    case "google":
      return labels.providerGoogle;
    default:
      return provider;
  }
}

function toDisplay(config: SetupConfig, version: string): SettingsDisplayConfig {
  const rawBudget = config.monthlyBudget;
  const monthlyBudget =
    rawBudget === 0 || rawBudget === null
      ? null
      : rawBudget ?? DEFAULT_MONTHLY_BUDGET;
  return {
    language: config.language ?? getLocale(),
    provider: config.provider,
    model: config.model,
    rootDir: config.rootDir,
    version,
    monthlyBudget,
  };
}

async function loadAuthenticatedModels(
  worker: SettingsWorkerAPI,
): Promise<{
  models: ModelInfo[];
  providerOptions: ProviderListEntry[];
  unauthenticated: SettingsProviderId[];
  reauth: SettingsProviderId[];
}> {
  const status = await worker.getAuthStatus();
  // The dropdown is built from the provider list — authenticated cloud
  // providers plus registered custom providers — not derived from the model
  // list (FR-PROVIDER-02, closing FR-SETTINGS-03's known defect).
  const providerOptions = (await worker.listProviders()).providers;
  const reauth = status.providers
    .filter((p) => p.needsReauth)
    .map((p) => p.buddyProvider);
  // FR-PROVIDER-05: a custom provider with a rejected token surfaces the
  // same re-key state as an expired cloud token — the credential state is
  // tracked identically, so the filter cannot be cloud-only.
  const authed = new Set(
    status.providers.filter((p) => p.hasAuth).map((p) => p.buddyProvider),
  );
  const unauthenticated = ADD_PROVIDER_CANDIDATES.filter(
    (p) => !authed.has(p) || reauth.includes(p),
  );
  const lists = await Promise.all(providerOptions.map((entry) => worker.listModels(entry.id)));
  return { models: lists.flat(), providerOptions, unauthenticated, reauth };
}

export function createSettingsController(options: {
  worker: SettingsWorkerAPI;
  getConfig: () => SetupConfig;
  onConfigChange: (config: SetupConfig) => void;
  version: string;
}): SettingsController {
  const open: Writable<boolean> = writable(false);
  const activeTab: Writable<SettingsTabId> = writable("general");
  const config = writable<SettingsDisplayConfig>(toDisplay(options.getConfig(), options.version));
  const models = writable<ModelInfo[]>([]);
  const providerOptions = writable<ProviderListEntry[]>([]);
  const loadingModels = writable(false);
  const addingProvider = writable(false);
  const authProvider = writable<SettingsProviderId | undefined>(undefined);
  const authLoggingIn = writable(false);
  const authError = writable<string | undefined>(undefined);
  const modelError = writable<string | undefined>(undefined);
  const authShowApiKey = writable(false);
  const unauthenticatedProviders = writable<SettingsProviderId[]>([]);
  const reauthProviders = writable<SettingsProviderId[]>([]);
  const providerAddedNotice = writable(false);
  const customImportError = writable<string | undefined>(undefined);
  const customImporting = writable(false);
  const usage = writable<UsageReport | undefined>(undefined);
  const usageLoading = writable(false);
  const jiraConfig = writable<ConnectorConfig>(emptyJiraConfig());
  const jiraTesting = writable(false);
  const jiraTestStatus = writable<"idle" | "ok" | "error">("idle");
  const jiraTestError = writable<string | undefined>(undefined);
  const jiraShowToken = writable(false);
  const slackConfig = writable<ConnectorConfig>(emptySlackConfig());
  const slackTesting = writable(false);
  const slackTestStatus = writable<"idle" | "ok" | "error">("idle");
  const slackTestError = writable<string | undefined>(undefined);
  const slackShowSecrets = writable(false);
  const lastModelByProvider = new Map<SettingsProviderId, string>();

  async function refreshUsage(): Promise<void> {
    usageLoading.set(true);
    try {
      usage.set(await options.worker.getUsage());
    } catch {
      usage.set(undefined);
    } finally {
      usageLoading.set(false);
    }
  }

  async function refreshModels(): Promise<void> {
    loadingModels.set(true);
    try {
      const result = await loadAuthenticatedModels(options.worker);
      models.set(result.models);
      providerOptions.set(result.providerOptions);
      unauthenticatedProviders.set(result.unauthenticated);
      reauthProviders.set(result.reauth);
    } catch (error) {
      // A failed refresh used to leave Settings silently empty — no dropdown,
      // no add-provider, no import block, and the rejection vanished as an
      // unhandledrejection in the webview console. Surfaced instead.
      modelError.set(
        error instanceof Error ? error.message : `Could not load providers: ${String(error)}`,
      );
    } finally {
      loadingModels.set(false);
    }
  }

  async function refreshModelsForProvider(provider: SettingsProviderId): Promise<void> {
    const newModels = await options.worker.listModels(provider);
    models.update((current) => {
      const without = current.filter((m) => m.provider !== provider);
      return [...without, ...newModels];
    });
    unauthenticatedProviders.update((list) => list.filter((p) => p !== provider));
    reauthProviders.update((list) => list.filter((p) => p !== provider));
  }

  return {
    open,
    activeTab,
    config,
    models,
    providerOptions,
    loadingModels,
    addingProvider,
    authProvider,
    authLoggingIn,
    authError,
    modelError,
    authShowApiKey,
    unauthenticatedProviders,
    reauthProviders,
    providerAddedNotice,
    customImportError,
    customImporting,
    usage,
    usageLoading,
    jiraConfig,
    jiraTesting,
    jiraTestStatus,
    jiraTestError,
    jiraShowToken,
    slackConfig,
    slackTesting,
    slackTestStatus,
    slackTestError,
    slackShowSecrets,
    openSettings() {
      const current = options.getConfig();
      config.set(toDisplay(current, options.version));
      lastModelByProvider.clear();
      // Seeded from the stored history, not just the active provider: the Map
      // used to be wiped here, so the memory lasted only while the panel
      // stayed open and switching back after reopening fell through to the
      // provider's first listed model.
      for (const [provider, model] of Object.entries(current.modelByProvider ?? {})) {
        if (model) lastModelByProvider.set(provider as SettingsProviderId, model);
      }
      lastModelByProvider.set(current.provider, current.model);
      addingProvider.set(false);
      authProvider.set(undefined);
      authError.set(undefined);
      modelError.set(undefined);
      authShowApiKey.set(false);
      providerAddedNotice.set(false);
      activeTab.set("general");
      open.set(true);
      void refreshModels();
      void refreshUsage();
    },
    closeSettings() {
      open.set(false);
      addingProvider.set(false);
      authProvider.set(undefined);
      authError.set(undefined);
    },
    setActiveTab(tab) {
      activeTab.set(tab);
      if (tab === "integrations") {
        void this.loadJiraIntegration();
        void this.loadSlackIntegration();
      }
    },
    async setLanguage(language) {
      setLocale(language);
      await options.worker.updateConfig({ language });
      const updated: SetupConfig = { ...options.getConfig(), language };
      options.onConfigChange(updated);
      config.update((current) => ({ ...current, language }));
    },
    async setModel(provider, model) {
      lastModelByProvider.set(provider, model);
      const previous = options.getConfig();
      // Recorded here too, not only by the worker. The worker writes
      // config.json immediately, but the panel reads the frontend's own copy
      // of the config — so leaving this out meant the choice was on disk and
      // invisible until the app restarted.
      const modelByProvider = { ...(previous.modelByProvider ?? {}), [provider]: model };
      const updated: SetupConfig = { ...previous, provider, model, modelByProvider };
      options.onConfigChange(updated);
      config.update((current) => ({ ...current, provider, model }));
      modelError.set(undefined);
      try {
        await options.worker.changeModel(provider, model);
      } catch (error) {
        options.onConfigChange(previous);
        config.update((current) => ({
          ...current,
          provider: previous.provider,
          model: previous.model,
        }));
        lastModelByProvider.set(previous.provider, previous.model);
        modelError.set(error instanceof Error ? error.message : String(error));
      }
    },
    getLastModelForProvider(provider) {
      return lastModelByProvider.get(provider);
    },
    startAddProvider(preferred?: SettingsProviderId) {
      addingProvider.set(true);
      authProvider.set(preferred);
      authError.set(undefined);
      authShowApiKey.set(preferred ? isApiKeyOnlyProvider(preferred) : false);
      providerAddedNotice.set(false);
    },
    cancelAddProvider() {
      addingProvider.set(false);
      authProvider.set(undefined);
      authError.set(undefined);
      authShowApiKey.set(false);
    },
    selectAuthProvider(provider) {
      authProvider.set(provider);
      authError.set(undefined);
      authShowApiKey.set(isApiKeyOnlyProvider(provider));
    },
    async submitAuthOAuth() {
      const provider = get(authProvider);
      if (!provider) return;
      authLoggingIn.set(true);
      authError.set(undefined);
      try {
        const result = await options.worker.loginOAuth(provider);
        if (!result.success) {
          // Cancelling is a decision, not a failure (FR-SETUP-05).
          if (!result.cancelled) {
            authError.set(result.error);
          }
          return;
        }
        await refreshModelsForProvider(provider);
        addingProvider.set(false);
        authProvider.set(undefined);
        providerAddedNotice.set(true);
      } finally {
        authLoggingIn.set(false);
      }
    },
    async submitAuthApiKey(apiKey, baseUrl) {
      const provider = get(authProvider);
      if (!provider) return;
      authLoggingIn.set(true);
      authError.set(undefined);
      try {
        const result = await options.worker.configureProviderKey(provider, apiKey, baseUrl);
        if (!result.valid) {
          authError.set(result.error);
          return;
        }
        await refreshModelsForProvider(provider);
        addingProvider.set(false);
        authProvider.set(undefined);
        providerAddedNotice.set(true);
      } finally {
        authLoggingIn.set(false);
      }
    },
    setAuthShowApiKey(show) {
      authShowApiKey.set(show);
      authError.set(undefined);
    },
    async importCustomProviders(modelsJsonPath: string, token?: string) {
      customImporting.set(true);
      customImportError.set(undefined);
      try {
        const result = await options.worker.importCustomProviders(modelsJsonPath, token);
        if (!result.ok) {
          customImportError.set(result.error);
          return false;
        }
        await refreshModels();
        providerAddedNotice.set(true);
        return true;
      } finally {
        customImporting.set(false);
      }
    },
    async setMonthlyBudget(amount) {
      await options.worker.updateConfig({ monthlyBudget: amount });
      const updated: SetupConfig = { ...options.getConfig(), monthlyBudget: amount };
      options.onConfigChange(updated);
      config.update((current) => ({ ...current, monthlyBudget: amount }));
      await refreshUsage();
    },
    async loadJiraIntegration() {
      const loaded = await options.worker.loadJiraConfig();
      jiraConfig.set({
        enabled: loaded?.enabled ?? false,
        baseUrl: loaded?.baseUrl ?? "",
        email: loaded?.email ?? "",
        token: loaded?.token ?? "",
        boardId: loaded?.boardId ?? "",
      });
      jiraTestStatus.set("idle");
      jiraTestError.set(undefined);
    },
    async saveJiraIntegration(configToSave) {
      await options.worker.saveJiraConfig(configToSave);
      jiraConfig.set(configToSave);
      jiraTestStatus.set("idle");
    },
    async testJiraIntegration(configToTest) {
      jiraTesting.set(true);
      jiraTestError.set(undefined);
      try {
        const result = await options.worker.testJiraConnection(configToTest);
        if (result.ok) {
          jiraTestStatus.set("ok");
        } else {
          jiraTestStatus.set("error");
          jiraTestError.set(resolveJiraTestError(result.error) ?? "Connection failed");
        }
      } finally {
        jiraTesting.set(false);
      }
    },
    setJiraShowToken(show) {
      jiraShowToken.set(show);
    },
    async loadSlackIntegration() {
      const loaded = await options.worker.loadSlackConfig();
      slackConfig.set({
        enabled: loaded?.enabled ?? false,
        token: loaded?.token ?? "",
        cookie: loaded?.cookie ?? "",
      });
      slackTestStatus.set("idle");
      slackTestError.set(undefined);
    },
    async saveSlackIntegration(configToSave) {
      await options.worker.saveSlackConfig(configToSave);
      slackConfig.set(configToSave);
      slackTestStatus.set("idle");
    },
    async testSlackIntegration(configToTest) {
      slackTesting.set(true);
      slackTestError.set(undefined);
      try {
        const result = await options.worker.testSlackConnection(configToTest);
        if (result.ok) {
          slackTestStatus.set("ok");
        } else {
          slackTestStatus.set("error");
          slackTestError.set(resolveSlackTestError(result.error) ?? "Connection failed");
        }
      } finally {
        slackTesting.set(false);
      }
    },
    setSlackShowSecrets(show) {
      slackShowSecrets.set(show);
    },
    formatCost: formatUsd,
  };
}

/** True when the user pressed the platform settings shortcut (Cmd/Ctrl+,). */
export function isSettingsShortcut(event: { key: string; metaKey?: boolean; ctrlKey?: boolean }): boolean {
  return event.key === "," && (event.metaKey === true || event.ctrlKey === true);
}
