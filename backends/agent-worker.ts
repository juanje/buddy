// backends/agent-worker.ts — Worker RPC entry point.
// Not the process entry point in production: the compiled sidecar starts at
// sidecar-entry.ts, which installs polyfills and embedded assets and only then
// imports this module (E12/E13b). In dev, tauri-plugin-js spawns this file
// directly under tsx — which is why something can work in dev and fail in the
// packaged binary.
//
// Detects first run (FR-SETUP-01), exposes WorkerAPI to the frontend over the
// kkrpc stdio transport, queues prompts until the session is ready (FR-CHAT-13),
// routes permission questions to the UI (FR-PERM-07) and starts the heartbeat.
// The session itself is built in session-boot.ts; permissions, prompt assembly,
// lifecycle (auto-commit, reflect) and the heartbeat live in their own modules.

// Workaround: Pi SDK's openai-codex.js loads node:crypto and node:http via
// async import() at module init but uses them synchronously in createState().
// In dev (no sidecar-entry.ts), the module isn't loaded until the user clicks
// "Sign in", and the Promises may not have resolved yet — first attempt fails
// with "OpenAI Codex OAuth is only available in Node.js environments".
// Importing the module early forces those Promises to settle before the wizard.
// In prod, sidecar-entry.ts imports it statically via registerBunOAuthFlows().
// Remove when upstream fixes the race (pi-ai openai-codex.js).
import("../node_modules/@earendil-works/pi-ai/dist/auth/oauth/openai-codex.js").catch(() => {});

import { RPCChannel } from "kkrpc";
import { nodeStdioTransport } from "kkrpc/stdio";

import type { FrontendAPI, PromptOptions, WorkerAPI } from "../shared/api";
import type { AllowedEntry } from "./allowed-paths";
import { addAllowedPath, loadAllowedPaths } from "./allowed-paths";
import {
  adoptBuddyInstance,
  createBuddyInstance,
  ensureGitRepository,
} from "./create-buddy";
import {
  assertSetupLocationAllowed,
  defaultBuddyLocation,
  validateLocation,
} from "./location";
import { buildAuthStatus } from "./auth-status";
import { buildProviderList } from "./provider-list";
import { runOAuthHealthChecks } from "./auth-health";
import { readCustomProviderAuthStates, runCustomProviderHealthChecks } from "./custom-provider-auth";
import { listRegisteredCustomProviders } from "./custom-providers";
import { listModelsForProvider } from "./model-listing";
import { resolveSessionModel } from "./model-switch";
import { OAuthService } from "./oauth-service";
import { alignHttpDispatcherWithPi } from "./pi-http-dispatcher";
import { checkPrerequisites } from "./prereqs";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { configureProviderKey, createBuddyModelRuntime } from "./provider-auth";
import {
  importCustomProvidersFile,
  readModelsJsonFile,
  registeredProviderBaseUrl,
} from "./custom-providers";
import { getDueDeferred, removeDueDeferredItems, toDeferredItemViews } from "./deferred";
import { buildOrientationData, markOrientationDismissed } from "./orientation";
import { fetchOneLinerFromSession } from "./orientation-one-liner";
import { toIsoDay } from "../shared/dates";
import { commitAll } from "./git";
import {
  CONSOLIDATION_RETRY_CEILING,
  FORBID_WORKER_AUTOSTART_ENV,
  GIT_COMMIT_PREFIX,
} from "../shared/defaults";
import { bootSession, augmentPromptWithAttachments } from "./session-boot";
import { buildClosurePrompt } from "./closure-prompt";
import { runTopicTransition } from "./topic-transition";
import { recoverStaleSession } from "./crash-recovery";
import { spawnReflectChild } from "./reflect-spawn";
import { detectFirstRun, updateAppConfig } from "./setup";
import { writePiSettings } from "../shared/pi-settings";
import { type AuthType, toPiProviderId } from "../shared/provider-mapping";
import { createWorkerCore } from "./worker-core";
import { startHeartbeat, type HeartbeatHandle } from "./heartbeat";
import { ensureConfigDirMode, globalConfigDir, globalConfigPath } from "./global-config";
import { bootDeployDocs, bootRefreshIfNeeded } from "./boot-refresh";
import { pruneSessionArtifacts } from "./session-log-prune";
import { createUsageTracker, resolveMonthlyBudget, type UsageTracker } from "./usage-tracker";
import { createPromptQueue } from "./prompt-queue";
import { resolveViewableDashboard } from "./dashboard/viewable-dashboard";
import { readViewableFile } from "./viewable-file";
import {
  loadJiraConfig,
  loadSlackConfig,
  saveJiraConfig,
  saveSlackConfig,
  testJiraConnectionFromConfig,
  testSlackConnectionFromConfig,
} from "./connectors/settings";

/**
 * Fire-and-forget notification to the frontend.
 *
 * A notification that cannot be delivered must never take the worker down: the
 * RPC channel can be gone while a heartbeat tick or a boot step is still in
 * flight. Written out at every call site, this was one forgotten try/catch away
 * from an unhandled throw inside a timer callback.
 */
function notifyFrontend(scope: string, method: string, send: () => void): void {
  try {
    const result = send() as unknown;
    // The call above only STARTS the RPC; its promise rejects later — when
    // the transport is gone, the call times out (kkrpc default: 30s), or the
    // frontend handler itself throws. A synchronous try/catch cannot reach
    // that, and an unhandled rejection exits the worker with code 1 — which
    // is exactly the outage this function exists to prevent. Observed live:
    // a boot-time notification rejected and the worker crash-looped.
    if (result instanceof Promise) {
      result.catch((err: unknown) => {
        console.error(`[${scope}] ${method} RPC failed:`, err);
      });
    }
  } catch (err) {
    console.error(`[${scope}] ${method} RPC failed:`, err);
  }
}

/**
 * Every FrontendAPI method. Typed as a full record so a method added to the
 * interface is a compile error here until it is listed — the same guarantee a
 * hand-written object literal gave, without twelve copies of the forwarding.
 */
const FRONTEND_METHODS: Record<keyof FrontendAPI, true> = {
  onAgentEvent: true,
  onWorkerError: true,
  onPermissionRequest: true,
  onOAuthEvent: true,
  onShowFile: true,
  onDeferredDue: true,
  onOneLiner: true,
  onBudgetAlert: true,
  onSessionReady: true,
  onTopicTransitionStart: true,
  onMaintenancePaused: true,
  onAuthError: true,
  onEndpointError: true,
};

/**
 * A FrontendAPI that forwards each call to `getFrontend()`, except for the
 * methods in `overrides`. The target is read on every call, never captured:
 * the RPC channel that provides it is created after this object is.
 */
function forwardFrontend(
  getFrontend: () => FrontendAPI,
  overrides: Partial<FrontendAPI>,
): FrontendAPI {
  const forwarded: Partial<Record<keyof FrontendAPI, (...args: unknown[]) => void>> = {};
  for (const name of Object.keys(FRONTEND_METHODS) as Array<keyof FrontendAPI>) {
    forwarded[name] = (...args) => {
      const target = getFrontend();
      (target[name] as (...a: unknown[]) => void).apply(target, args);
    };
  }
  return { ...forwarded, ...overrides } as FrontendAPI;
}

/**
 * Every call from the worker to the frontend is a notification: nothing in
 * the worker awaits its result, so none may take the process down when its
 * promise rejects — a closed transport, kkrpc's 30s timeout, or a throwing
 * frontend handler. An unhandled rejection exits Node with code 1, which is
 * the outage notifyFrontend documents but could not prevent alone: its
 * synchronous try/catch never sees a promise that rejects later. Wrapping the
 * channel API once fixes every call site, current and future, including the
 * ones that do not go through notifyFrontend (onAgentEvent above all — every
 * chat event). Observed live as a boot-time crash loop: exit code 1, the app
 * left with a lost-connection banner and an empty Settings.
 */
export function rejectionSafeFrontend(api: FrontendAPI): FrontendAPI {
  return new Proxy(api, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const result = value.apply(target, args) as unknown;
        if (result instanceof Promise) {
          result.catch((err: unknown) => {
            console.error(`[frontend] ${String(prop)} RPC failed:`, err);
          });
        }
        return result;
      };
    },
  });
}

export interface WorkerDeps {
  /**
   * Injectable so a test can hold it pending. It reaches the network — the Pi
   * model catalogue — and nothing on the startup path may wait for that.
   */
  createModelRuntime?: () => Promise<ModelRuntime>;
  /** Streams for the RPC transport. Defaults to this process's stdio. */
  streams?: { readable: NodeJS.ReadableStream; writable: NodeJS.WritableStream };
  /** Process exit, injectable so tests can drive the shutdown path. */
  exitProcess?: (code: number) => void;
}

export async function main(deps: WorkerDeps = {}): Promise<void> {
  const configDir = globalConfigDir();
  ensureConfigDirMode(configDir); // NFR-SEC-17, before anything is written into it
  bootRefreshIfNeeded(configDir);
  await alignHttpDispatcherWithPi();

  // Started, not awaited. Building the runtime fetches the remote model
  // catalogue, and on 2026-08-01 `pi.dev` began accepting connections without
  // ever answering: every launch cost 15s of blank window, because the RPC
  // channel below did not exist yet. Buddy's own availability must not depend
  // on a third party's (NFR-PERF-02). Each use awaits it; all of them run after
  // the channel is up.
  const modelRuntimeReady = (deps.createModelRuntime ?? createBuddyModelRuntime)();
  // A rejection here is surfaced where it is awaited, but an unawaited promise
  // that rejects first would take the process down.
  modelRuntimeReady.catch(() => {});

  // FR-SETUP-01: on first run there is no buddy directory to open a session in.
  // The channel is created either way (the wizard talks to the worker later);
  // the Pi session only exists when a buddy instance is configured, rooted at its dir.
  let setupState = detectFirstRun(globalConfigPath());

  let core: ReturnType<typeof createWorkerCore> | undefined;
  // FR-CHAT-13: the UI is interactive before the session is. Prompts sent
  // during boot are held here rather than reaching `core?.api.prompt(...)`
  // with `core` undefined, where optional chaining discarded them silently.
  const promptQueue = createPromptQueue();
  let heartbeat: HeartbeatHandle | undefined;
  // Definite assignment: set right after the channel is created below, and
  // bootSession only runs after that.
  let frontend!: FrontendAPI;
  /** Suppress agent events during silent one-liner recap (FR-ORIENT-03). */
  let suppressAgentEvents = false;
  const sessionFrontend = forwardFrontend(() => frontend, {
    onAgentEvent(event) {
      if (!suppressAgentEvents) frontend.onAgentEvent(event);
    },
  });

  // Pending permission questions: id → resolver (FR-PERM-07). The tool call
  // awaits inside the beforeToolCall hook until the user answers in the chat.
  const pendingPermissions = new Map<number, (allow: boolean) => void>();
  let nextPermissionId = 1;
  const sessionAllowedPaths = new Set<string>();
  let persistentAllowedPaths: AllowedEntry[] = loadAllowedPaths(configDir);

  let oauthService: OAuthService | undefined;
  let usageTracker: UsageTracker | undefined;
  /** Pi provider ids that failed OAuth health check at boot (FR-AUTH-01). */
  let reauthProviders = new Set<string>();

  /**
   * Auth status shared by the getAuthStatus and listProviders handlers.
   * A local function, deliberately NOT `this.getAuthStatus()`: the receiver
   * kkrpc binds to a handler is not contractual — it differs between
   * transports (a direct stdio channel binds the expose object; the
   * webview→Rust→stdio path does not), and `this.getAuthStatus is not a
   * function` took Settings down live with no error in the UI. Handlers in
   * the expose object must not call each other through `this`.
   */
  async function buildAuthStatusResult() {
    return buildAuthStatus(await modelRuntimeReady, {
      needsReauthProviders: reauthProviders,
      customProviders: readCustomProviderAuthStates(),
    });
  }

  function getBudgetLimit(): number | null {
    if (setupState.firstRun) return null;
    return resolveMonthlyBudget(setupState.config);
  }

  function ensureUsageTracker(): UsageTracker {
    if (!usageTracker) {
      usageTracker = createUsageTracker(configDir, {
        getBudget: getBudgetLimit,
        onBudgetAlert: (status) =>
          notifyFrontend("usage", "onBudgetAlert", () => frontend.onBudgetAlert(status)),
      });
    }
    return usageTracker;
  }

  async function ensureOAuthService(): Promise<OAuthService> {
    if (!oauthService) {
      oauthService = new OAuthService(await modelRuntimeReady, {
        onEvent: (event) => frontend.onOAuthEvent(event),
      });
    }
    return oauthService;
  }

  function stopHeartbeat(): void {
    heartbeat?.stop();
    heartbeat = undefined;
  }

  async function restartHeartbeat(rootDir: string): Promise<void> {
    stopHeartbeat();
    heartbeat = startHeartbeat({
      rootDir,
      modelRuntime: await modelRuntimeReady,
      isStreaming: () => core?.isStreaming() ?? false,
      isBudgetNearLimit: () => ensureUsageTracker().isBudgetNearLimit(),
      onDeferredDue: (items) => {
        console.error(`[heartbeat] onDeferredDue: ${items.length} item(s), forwarding to frontend…`);
        notifyFrontend("heartbeat", "onDeferredDue", () => frontend.onDeferredDue(items));
      },
      onMaintenancePaused: (depth) =>
        notifyFrontend("heartbeat", "onMaintenancePaused", () =>
          frontend.onMaintenancePaused({
            depth,
            consecutiveFailures: CONSOLIDATION_RETRY_CEILING,
          }),
        ),
    });
  }

  async function startSession(
    rootDir: string,
    options?: { firstSession?: boolean; name?: string; about?: string },
  ): Promise<void> {
    if (core) return;

    recoverStaleSession(rootDir, spawnReflectChild);
    pruneSessionArtifacts(rootDir);

    const runtime = await modelRuntimeReady;
    reauthProviders = await runOAuthHealthChecks(runtime);
    // FR-PROVIDER-05: custom providers are health-checked like cloud ones —
    // a rejected token or a missing credential gates the boot on the auth
    // card (merged into the same needsReauth set FR-AUTH-02b reads).
    const customReauth = await runCustomProviderHealthChecks();
    if (customReauth.size > 0) {
      reauthProviders = new Set([...reauthProviders, ...customReauth]);
    }

    const booted = await bootSession(
      rootDir,
      {
        frontend: sessionFrontend,
        modelRuntime: runtime,
        // FR-PROVIDER-03: names the endpoint when it fails mid-session.
        // Read lazily so a model switch via Settings is picked up; for cloud
        // providers this resolves to undefined and nothing is emitted.
        resolveEndpointUrl: () =>
          setupState.firstRun ? undefined : registeredProviderBaseUrl(setupState.config.provider),
        sessionAllowedPaths,
        persistentAllowedPaths: () => persistentAllowedPaths,
        usageTracker: ensureUsageTracker(),
        requestPermission: (request) => {
          const id = nextPermissionId++;
          return new Promise<boolean>((resolveAnswer) => {
            pendingPermissions.set(id, resolveAnswer);
            frontend.onPermissionRequest({ ...request, id });
          });
        },
      },
      {
        ...options,
        reauthProviders,
        customProviderIds: listRegisteredCustomProviders().map((p) => p.id),
        onSessionComplete: (hadActivity) => heartbeat?.incrementSessionCounter(hadActivity),
        isBudgetNearLimit: () => ensureUsageTracker().isBudgetNearLimit(),
      },
    );
    if (!booted) return;
    core = booted.core;
    await restartHeartbeat(rootDir);
    ensureUsageTracker().checkAndFireAlerts();
    // FR-CHAT-13: tell the frontend before flushing, so the "preparing" notice
    // clears as the queued prompt starts streaming rather than after it ends.
    notifyFrontend("boot", "onSessionReady", () => frontend.onSessionReady());
    // Anything the user typed while the context injection was running goes
    // now, in the order they sent it.
    await promptQueue.ready((text, promptOptions) => booted.core.api.prompt(text, promptOptions));
  }

  // The readable (stdin) is the lifecycle stream: its end means the frontend
  // is gone — window destroyed, app crashed, dev process killed, or an HMR
  // reconnect retiring this worker. Explicit so injected test streams get
  // onClose too, not only the default process.stdin.
  const transport = nodeStdioTransport(
    deps.streams
      ? { ...deps.streams, lifecycle: deps.streams.readable }
      : undefined,
  );
  const channel = new RPCChannel<WorkerAPI, FrontendAPI>(transport, {
    expose: {
      async prompt(text: string, options?: PromptOptions) {
        if (!setupState.firstRun && ensureUsageTracker().isBudgetExceeded()) {
          throw new Error("Monthly budget reached");
        }
        const augmented = await augmentPromptWithAttachments(text, sessionAllowedPaths, options);
        await promptQueue.submit(
          augmented.text,
          augmented.images ? { images: augmented.images } : undefined,
        );
      },
      async abort() {
        await core?.api.abort();
      },
      async getDeferredItems() {
        if (setupState.firstRun) return [];
        const today = toIsoDay(new Date());
        return toDeferredItemViews(getDueDeferred(setupState.config.rootDir), today);
      },
      async getOrientationData() {
        if (setupState.firstRun) return null;
        const today = toIsoDay(new Date());
        return buildOrientationData(setupState.config.rootDir, today);
      },
      async dismissOrientation() {
        if (setupState.firstRun) return;
        const today = toIsoDay(new Date());
        markOrientationDismissed(setupState.config.rootDir, today);
        await commitAll(setupState.config.rootDir, `${GIT_COMMIT_PREFIX} dismiss orientation`);
      },
      async requestOneLiner() {
        if (setupState.firstRun || !core) return;
        suppressAgentEvents = true;
        try {
          const text = await fetchOneLinerFromSession(core.session);
          if (text) {
            notifyFrontend("orient", "onOneLiner", () => frontend.onOneLiner(text));
          }
        } finally {
          suppressAgentEvents = false;
        }
      },
      async dismissDeferredItems() {
        if (setupState.firstRun) return;
        removeDueDeferredItems(setupState.config.rootDir);
        await commitAll(setupState.config.rootDir, `${GIT_COMMIT_PREFIX} dismiss deferred reminders`);
      },
      async getSetupState() {
        return setupState;
      },
      async checkPrerequisites() {
        return checkPrerequisites();
      },
      async getDefaultLocation() {
        return defaultBuddyLocation();
      },
      async validateLocation(path: string) {
        return validateLocation(path);
      },
      async configureProviderKey(provider, apiKey, baseUrl) {
        const result = await configureProviderKey(provider, apiKey, { baseUrl });
        if (result.valid) {
          const runtime = await modelRuntimeReady;
          await runtime.setRuntimeApiKey(toPiProviderId(provider, "api_key"), apiKey);
        }
        return result;
      },
      async importCustomProviders(modelsJsonPath, token) {
        // FR-PROVIDER-01: the file is read worker-side, not shipped from the
        // frontend, and validated before anything is written. The live
        // runtime is refreshed so the provider is usable without a restart.
        let raw: string;
        try {
          raw = readModelsJsonFile(modelsJsonPath);
        } catch (error) {
          return {
            ok: false as const,
            error: `Could not read the file: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
        const runtime = await modelRuntimeReady;
        return importCustomProvidersFile(raw, { token, runtime });
      },
      async loginOAuth(provider) {
        const result = await (await ensureOAuthService()).login(provider);
        if (result.success) {
          reauthProviders.delete(toPiProviderId(provider));
        }
        return result;
      },
      async answerOAuthPrompt(requestId, value) {
        (await ensureOAuthService()).answerPrompt(requestId, value);
      },
      async cancelOAuthLogin() {
        (await ensureOAuthService()).cancel();
      },
      async listModels(provider) {
        const runtime = await modelRuntimeReady;
        const authType: AuthType | undefined =
          provider === "openai" && runtime.hasConfiguredAuth("openai") ? "api_key" : undefined;
        return listModelsForProvider(runtime, provider, undefined, authType);
      },
      async getAuthStatus() {
        return buildAuthStatusResult();
      },
      async listProviders() {
        // FR-PROVIDER-02: the Settings dropdown is built from this list, not
        // from the model list.
        const status = await buildAuthStatusResult();
        return buildProviderList(status);
      },
      async runSetup(config, mode = "create") {
        // FR-SETUP-11: the wizard gates on this too, but the worker decides.
        // The frontend chooses what to offer; only the worker decides what is
        // allowed (NFR-SEC-08). Getting it wrong runs cpSync with force: true
        // and `git init` inside a directory full of the user's own files.
        assertSetupLocationAllowed(config.rootDir, mode);
        if (mode === "import") {
          adoptBuddyInstance({ config, configPath: globalConfigPath() });
          await ensureGitRepository(config.rootDir);
        } else {
          await createBuddyInstance({ config, configPath: globalConfigPath() });
        }
        setupState = { firstRun: false, config };
        await startSession(config.rootDir, {
          firstSession: mode === "create",
          name: config.name,
          about: config.about,
        });
      },
      async resolvePermission(id, allow, persist) {
        const resolveAnswer = pendingPermissions.get(id);
        pendingPermissions.delete(id);
        if (allow && persist) {
          persistentAllowedPaths = addAllowedPath(configDir, persist);
        }
        resolveAnswer?.(allow);
      },
      async updateConfig(patch) {
        if (setupState.firstRun) {
          throw new Error("App is not configured");
        }
        const updated = updateAppConfig(patch, globalConfigPath());
        setupState = { firstRun: false, config: updated };
        if (patch.monthlyBudget !== undefined) {
          usageTracker?.resetSessionAlertDedup();
          usageTracker?.checkAndFireAlerts();
        }
      },
      async changeModel(provider, model) {
        if (setupState.firstRun) {
          throw new Error("App is not configured");
        }
        if (!core) {
          throw new Error("No active session");
        }
        const runtime = await modelRuntimeReady;
        const authType: AuthType | undefined =
          provider === "openai" && runtime.hasConfiguredAuth("openai") ? "api_key" : undefined;
        const resolved = await resolveSessionModel(runtime, provider, model, authType);
        await core.api.setModel(resolved);
        writePiSettings(setupState.config.rootDir, { provider, model }, authType);
        // Recorded per provider as well as globally: switching back should
        // return to what the user picked, not to the provider's first listing.
        const modelByProvider = { ...setupState.config.modelByProvider, [provider]: model };
        const updated = updateAppConfig({ provider, model, modelByProvider }, globalConfigPath());
        setupState = { firstRun: false, config: updated };
      },
      async getUsage() {
        if (setupState.firstRun) {
          throw new Error("App is not configured");
        }
        return ensureUsageTracker().getUsageReport();
      },
      async readViewableFile(href: string) {
        if (setupState.firstRun) {
          throw new Error("App is not configured");
        }
        return readViewableFile(setupState.config.rootDir, href);
      },
      async resolveDashboard(href: string) {
        if (setupState.firstRun) {
          throw new Error("App is not configured");
        }
        return resolveViewableDashboard(setupState.config.rootDir, href);
      },
      async loadJiraConfig() {
        return loadJiraConfig();
      },
      async saveJiraConfig(config) {
        saveJiraConfig(config);
      },
      async testJiraConnection(config) {
        return testJiraConnectionFromConfig(config);
      },
      async loadSlackConfig() {
        return loadSlackConfig();
      },
      async saveSlackConfig(config) {
        saveSlackConfig(config);
      },
      async testSlackConnection(config) {
        return testSlackConnectionFromConfig(config);
      },
      async shutdown() {
        // Delegates to the worker's own shutdown sequence; if the frontend
        // gives up waiting, the transport-close path finishes the same work.
        await beginShutdown("rpc shutdown");
      },
      async newTopic() {
        if (setupState.firstRun) return;
        await runTopicTransition(topicTransitionDeps());
      },
      async wrapUp() {
        if (setupState.firstRun || !core) return;
        await core.session.prompt(buildClosurePrompt());
      },
    },
  });

  function topicTransitionDeps() {
    return {
      hasCore: () => core !== undefined,
      shutdownCore: async () => {
        await core!.api.shutdown();
      },
      stopHeartbeat: () => stopHeartbeat(),
      disposeCore: () => {
        core!.dispose();
      },
      clearCoreRef: () => {
        core = undefined;
      },
      onTransitionStart: () =>
        notifyFrontend("topic", "onTopicTransitionStart", () =>
          frontend.onTopicTransitionStart(),
        ),
      startSession: (rootDir: string) => startSession(rootDir),
      rootDir: setupState.firstRun ? "" : setupState.config.rootDir,
    };
  }

  frontend = rejectionSafeFrontend(channel.getAPI());

  /**
   * The worker owns its shutdown. The frontend asks via RPC when it can, but a
   * close must not depend on that handshake: the window can be destroyed while
   * the worker is busy (the RPC then races a 2s frontend timeout and loses),
   * the app can crash, the dev process can be killed, and an HMR reconnect
   * kills this worker by name. Whenever the transport dies or a termination
   * signal arrives, the worker ends the session itself — fork, detached
   * reflect child, exit — after letting an in-flight consolidation finish
   * (bounded). Found live: three closes in one day died mid-work with no
   * session end; boot recovery caught them, but the close itself must not
   * depend on winning a race.
   */
  let shutdownSequence: Promise<void> | undefined;
  const exitProcess = deps.exitProcess ?? ((code: number) => process.exit(code));
  function beginShutdown(reason: string): Promise<void> {
    shutdownSequence ??= (async () => {
      try {
        heartbeat?.stop();
        await heartbeat?.waitForIdle();
        await core?.api.shutdown();
      } catch (error) {
        console.error(`[shutdown] (${reason}) failed:`, error);
      } finally {
        core?.dispose();
        core = undefined;
      }
    })();
    return shutdownSequence;
  }

  transport.onClose?.(() => {
    void beginShutdown("frontend transport closed").finally(() => exitProcess(0));
  });
  process.on("SIGTERM", () => {
    void beginShutdown("SIGTERM").finally(() => exitProcess(0));
  });
  process.on("SIGINT", () => {
    void beginShutdown("SIGINT").finally(() => exitProcess(0));
  });

  // Deploy docs after the RPC channel is up — docs are read on demand by the
  // agent, not needed for session creation. Prompts were already deployed in
  // bootRefreshIfNeeded (needed for system prompt assembly).
  // Unconditional: idempotent write (~14 files, ~50KB). Prevents stale docs
  // when a previous boot wrote last_app_version but crashed before reaching
  // this point (the version marker lives inside bootRefreshIfNeeded).
  bootDeployDocs(configDir);

  if (!setupState.firstRun) {
    await startSession(setupState.config.rootDir);
  }
}

// Importing this module must not start a worker: the test that drives `main`
// with a pending model runtime imports it (NFR-TEST-02 has the same shape for
// reflect spawning).
if (!process.env[FORBID_WORKER_AUTOSTART_ENV]) {
  main().catch((err) => {
    // Worker crash surfaces as a process exit; tauri-plugin-js onExit notifies
    // the frontend, which shows a friendly error + restart option (NFR-REL-05).
    console.error("[agent-worker] fatal:", err);
    process.exit(1);
  });
}
