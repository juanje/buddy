// shared/api.ts — Type-safe contract between frontend and worker (kkrpc).

import type { ConnectorConfig } from "./connector-types";
import type { ResolvedDashboard } from "./dashboard/types";
import type { TaskItem } from "./task-types";

export type { ConnectorConfig };

/** Pi session event forwarded verbatim from worker to frontend. */
export interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

/** Assistant message delta carried inside `message_update` events. */
export interface AssistantMessageEventLike {
  type: string;
  delta?: string;
  contentIndex?: number;
  [key: string]: unknown;
}

/** Options for prompt() — FR-INGEST-03/05 file and image attachments. */
export interface PromptOptions {
  attachments?: string[];
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
}

/** The built-in cloud providers. Any other id is a custom provider registered in ~/.buddy/models.json (FR-PROVIDER-02). */
export type CloudProviderId = "anthropic" | "openai" | "google";

// FR-SETUP-01/02: first-run wizard configuration.
export interface SetupConfig {
  rootDir: string;
  /** A cloud provider id or a custom provider id from models.json — it already is the Pi provider id (FR-PROVIDER-02). */
  provider: CloudProviderId | (string & {});
  model: string;
  language?: "es" | "en";
  name?: string;
  about?: string;
  /** Monthly spend cap in USD. 0 or null disables (FR-COST-03). */
  monthlyBudget?: number | null;
  /**
   * The last model chosen for each provider, so switching back returns to the
   * user's choice rather than to whichever the provider lists first — which is
   * typically its most expensive.
   */
  modelByProvider?: Partial<Record<SetupConfig["provider"], string>>;
}

/** Aggregated token/cost totals (FR-COST-02). */
export interface UsageSummary {
  totalCost: number;
  totalTokens: number;
  messageCount: number;
}

/** Budget evaluation for the current month (FR-COST-03). */
export interface BudgetStatus {
  level: "ok" | "warning" | "exceeded" | "disabled";
  percent: number;
  remaining: number;
  budget: number | null;
  monthlyCost: number;
}

/** Full usage snapshot returned to Settings (FR-COST-02/03). */
export interface UsageReport {
  session: UsageSummary;
  monthly: UsageSummary;
  budget: BudgetStatus;
}

/** Result of first-run detection against ~/.buddy/config.json (FR-SETUP-01). */
export type SetupState = { firstRun: true } | { firstRun: false; config: SetupConfig };

/**
 * Buddy location validation result (FR-SETUP-03). "existing-buddy" marks a
 * directory holding a buddy instance, offered for import (FR-SETUP-08).
 */
export interface LocationCheck {
  status:
    | "ok-new"
    | "ok-empty"
    | "existing-buddy"
    | "incomplete-buddy"
    | "not-empty"
    | "not-a-directory";
  /**
   * For "existing-buddy": provider/model read from the instance's own
   * .pi/settings.json, when present. A complete pair allows direct adoption
   * without re-running the provider and model steps (FR-SETUP-08).
   */
  buddySettings?: { provider?: string; model?: string };
  /**
   * For "incomplete-buddy": what the directory is missing (FR-SETUP-12). A
   * half-created instance has `agent_brain/` but not the rest, and offering it
   * for import produces a permanently broken install.
   */
  missing?: string[];
}

/** API key validation verdict (FR-SETUP-04). */
export type KeyCheck = { valid: true } | { valid: false; error: string };

/**
 * Result of importing custom provider definitions from a models.json file
 * (FR-PROVIDER-01). `providers` lists the ids that were merged into
 * ~/.buddy/models.json.
 */
export type CustomProviderImportResult =
  | { ok: true; providers: string[] }
  | { ok: false; error: string };

export type SetupProviderId = SetupConfig["provider"];

/** One selectable provider in Settings and the wizard (FR-PROVIDER-02). */
export interface ProviderListEntry {
  /** Buddy provider id: a cloud id or a custom provider id from models.json. */
  id: SetupProviderId;
  /** A custom provider's display name from models.json; cloud providers are labelled in the frontend. */
  label?: string;
  kind: "cloud" | "custom";
  /** Cloud: a credential is configured. A custom provider is configured by registration itself. */
  hasAuth: boolean;
}

/** The provider list the Settings dropdown is built from (FR-PROVIDER-02). */
export interface ProviderListResult {
  providers: ProviderListEntry[];
}

/**
 * OAuth login result (FR-SETUP-05).
 *
 * `cancelled` is the authority on "the user closed the window", and it exists
 * because that used to be decided by string-comparing `error` against
 * `"Login cancelled"` — in the worker and in two frontend controllers, across
 * the RPC boundary. An English sentence was acting as a status code, so
 * localizing it or the SDK rewording its abort message would have turned every
 * cancellation into an error dialog with nothing to catch it.
 */
export type OAuthLoginResult =
  | { success: true }
  | { success: false; cancelled: boolean; error: string };

/** Model entry for wizard model selection (live or curated). */
export interface ModelInfo {
  id: string;
  label: string;
  provider: SetupProviderId;
  tier?: "fast" | "balanced" | "powerful";
  recommended?: boolean;
}

/** Auth status for a Pi provider. */
export interface AuthProviderStatus {
  piProviderId: string;
  buddyProvider: SetupProviderId;
  hasAuth: boolean;
  authType?: "api_key" | "oauth";
  /** OAuth credential exists but probe failed — user must re-login (FR-AUTH-01). */
  needsReauth?: boolean;
}

export interface AuthStatusResult {
  providers: AuthProviderStatus[];
}

/** Auth failure surfaced to the chat UI (FR-AUTH-02). */
export interface AuthErrorEvent {
  provider: SetupProviderId;
  message: string;
}

/** Endpoint failure surfaced to the chat UI (FR-PROVIDER-03). */
export interface EndpointErrorEvent {
  /** The custom provider's baseUrl, so the guidance can name it. */
  url: string;
  /** The failure as the SDK reported it (e.g. "fetch failed"). */
  message: string;
}

/** Events forwarded from worker during OAuth login (FR-SETUP-05). */
export type OAuthUIEvent =
  | { type: "auth_url"; url: string; instructions?: string }
  | { type: "device_code"; userCode: string; verificationUri: string; message?: string }
  | { type: "info"; message: string }
  | { type: "progress"; message: string }
  | {
      type: "prompt";
      requestId: number;
      promptType: string;
      message: string;
      options?: string[];
      placeholder?: string;
    }
  | { type: "complete" }
  | { type: "error"; message: string };

/** Persistent outside-path approval (FR-PERM-06). */
export interface AllowedPathPersist {
  path: string;
  type: "file" | "directory";
}

/** A permission question the agent is waiting on (FR-PERM-02/03/07). */
export interface PermissionRequest {
  id: number;
  kind: "identity-write" | "outside" | "delete-file" | "task-remove";
  op: "read" | "write";
  path: string;
}

/** System prerequisites report for the setup wizard (FR-SETUP-02). */
export interface PrereqStatus {
  gitInstalled: boolean;
  gitVersion?: string;
  /** Node's process.platform on the worker ("darwin" | "linux" | "win32" | …). */
  platform: string;
}

/** Background maintenance abandoned at a depth after repeated failures (FR-CONSOL-09). */
export interface MaintenancePausedInfo {
  depth: number;
  consecutiveFailures: number;
}

/** Due/overdue deferred item for the welcome banner (FR-DEFERRED-01 visual). */
export interface DeferredItemView {
  type: string;
  dueDate: string;
  source: string;
  text: string;
  overdue: boolean;
}

/** First-open orientation card payload (FR-ORIENT-02). */
export interface OrientationData {
  deferred: DeferredItemView[];
  nextTasks: TaskItem[];
}

/** Frontend calls these on the worker. */
export interface WorkerAPI {
  prompt(text: string, options?: PromptOptions): Promise<void>;
  abort(): Promise<void>;
  /** Due/overdue deferred items for the chat welcome state (FR-DEFERRED-01). */
  getDeferredItems(): Promise<DeferredItemView[]>;
  /** Acknowledge due items: remove from deferred.md (FR-DEFERRED-01 dismiss). */
  dismissDeferredItems(): Promise<void>;
  /** First-open orientation data; null when already shown today (FR-ORIENT-02). */
  getOrientationData(): Promise<OrientationData | null>;
  /** Dismiss orientation card for today (FR-ORIENT-02/05). Does not acknowledge deferred items. */
  dismissOrientation(): Promise<void>;
  /** Silent agent recap for first open of the day (FR-ORIENT-03). */
  requestOneLiner(): Promise<void>;
  getSetupState(): Promise<SetupState>;
  checkPrerequisites(): Promise<PrereqStatus>;
  getDefaultLocation(): Promise<string>;
  validateLocation(path: string): Promise<LocationCheck>;
  configureProviderKey(
    provider: SetupConfig["provider"],
    apiKey: string,
    baseUrl?: string,
  ): Promise<KeyCheck>;
  /** Import custom provider definitions from a models.json file (FR-PROVIDER-01). */
  importCustomProviders(modelsJsonPath: string, token?: string): Promise<CustomProviderImportResult>;
  /** Browser OAuth login via Pi SDK (FR-SETUP-05). */
  loginOAuth(provider: SetupConfig["provider"]): Promise<OAuthLoginResult>;
  /** Answer a pending OAuth prompt from the SDK (select, manual_code, text). */
  answerOAuthPrompt(requestId: number, value: string): Promise<void>;
  /** Cancel an in-flight OAuth login. */
  cancelOAuthLogin(): Promise<void>;
  /** List models available for a provider (live SDK, curated fallback). */
  listModels(provider: SetupConfig["provider"]): Promise<ModelInfo[]>;
  /** The selectable provider list: authenticated cloud providers + registered custom providers (FR-PROVIDER-02). */
  listProviders(): Promise<ProviderListResult>;
  /** Which providers have configured credentials. */
  getAuthStatus(): Promise<AuthStatusResult>;
  /**
   * Finish setup and boot the session. "create" builds a fresh buddy instance from
   * templates (FR-SETUP-06); "import" adopts an existing one without
   * overwriting anything (FR-SETUP-08). Default: "create".
   */
  runSetup(config: SetupConfig, mode?: "create" | "import"): Promise<void>;
  /** Answer a pending permission request (FR-PERM-07). */
  resolvePermission(id: number, allow: boolean, persist?: AllowedPathPersist): Promise<void>;
  /** Merge settings into ~/.buddy/config.json (FR-SETTINGS-02). */
  updateConfig(patch: Partial<Pick<SetupConfig, "language" | "monthlyBudget">>): Promise<void>;
  /** Switch model mid-session and persist (FR-SETTINGS-03). */
  changeModel(provider: SetupConfig["provider"], model: string): Promise<void>;
  /** Session + monthly usage and budget status (FR-COST-02/03). */
  getUsage(): Promise<UsageReport>;
  /**
   * Read a file the agent linked to, for the inline viewer (FR-CHAT-11).
   * `href` is the raw link target — untrusted, validated worker-side. Rejects
   * anything outside the viewable directories or file types. The frontend has
   * no filesystem access of its own (NFR-SEC-09).
   */
  readViewableFile(href: string): Promise<string>;
  /**
   * Resolve a dashboard file to a view model (FR-DASH-02). Validates containment
   * and requires `user/dashboards/` + `type: dashboard`.
   */
  resolveDashboard(href: string): Promise<ResolvedDashboard>;
  /** Load Jira integration config (FR-JIRA-04). */
  loadJiraConfig(): Promise<ConnectorConfig | undefined>;
  /** Persist Jira integration config (FR-JIRA-04). */
  saveJiraConfig(config: ConnectorConfig): Promise<void>;
  /** Probe Jira credentials (FR-JIRA-04). */
  testJiraConnection(config: ConnectorConfig): Promise<{ ok: boolean; error?: string }>;
  /** Load Slack integration config (FR-SLACK-01). */
  loadSlackConfig(): Promise<ConnectorConfig | undefined>;
  /** Persist Slack integration config (FR-SLACK-01). */
  saveSlackConfig(config: ConnectorConfig): Promise<void>;
  /** Probe Slack session credentials (FR-SLACK-01). */
  testSlackConnection(config: ConnectorConfig): Promise<{ ok: boolean; error?: string }>;
  shutdown(): Promise<void>;
  /** End the current session and start a fresh one (FR-TOPIC-02). */
  newTopic(): Promise<void>;
  /** Inject interactive closure prompt in current session (FR-TOPIC-03). */
  wrapUp(): Promise<void>;
}

/**
 * Session-scoped subset of WorkerAPI: what the chat needs once a buddy instance is
 * configured. Setup concerns (detection, prerequisites) live in the worker
 * entry point because they must answer before any session exists.
 */
export type ChatWorkerAPI = Pick<
  WorkerAPI,
  | "prompt"
  | "abort"
  | "resolvePermission"
  | "shutdown"
  | "dismissDeferredItems"
  | "newTopic"
  | "wrapUp"
>;

/** Setup-scoped subset of WorkerAPI: what the wizard needs (FR-SETUP-02+). */
export type SetupWorkerAPI = Pick<
  WorkerAPI,
  | "checkPrerequisites"
  | "getDefaultLocation"
  | "validateLocation"
  | "configureProviderKey"
  | "importCustomProviders"
  | "loginOAuth"
  | "answerOAuthPrompt"
  | "cancelOAuthLogin"
  | "listModels"
  | "listProviders"
  | "getAuthStatus"
  | "runSetup"
>;

/** Worker calls these on the frontend. */
export interface FrontendAPI {
  onAgentEvent(event: AgentEvent): void;
  onWorkerError(error: string): void;
  /** A tool call is waiting on the user's permission (FR-PERM-07). */
  onPermissionRequest(request: PermissionRequest): void;
  /** OAuth login progress (FR-SETUP-05). */
  onOAuthEvent(event: OAuthUIEvent): void;
  /**
   * The agent asked for a file to be opened in the viewer (FR-CHAT-17).
   *
   * `relPath` has already been validated worker-side, exactly as a clicked
   * link is — the frontend holds no filesystem capability and does not decide
   * this (NFR-SEC-09).
   */
  onShowFile(relPath: string): void;
  /** Deferred items surfaced by heartbeat (FR-DEFERRED-02). */
  onDeferredDue(items: DeferredItemView[]): void;
  /** Agent-generated where-we-left-off recap (FR-ORIENT-03). */
  onOneLiner(text: string): void;
  /** Budget threshold crossed (80% warning or 100% exceeded) (FR-COST-03). */
  onBudgetAlert(status: BudgetStatus): void;
  /**
   * The Pi session finished booting and is accepting prompts (FR-CHAT-13).
   *
   * Boot performs a full LLM call — the silent context injection — before the
   * worker core exists. The frontend is interactive throughout, so it uses this
   * to decide whether to tell the user anything: nothing when boot is quick,
   * a notice when it drags. Prompts sent meanwhile are queued, never lost.
   */
  onSessionReady(): void;
  /**
   * Topic transition started — shutdown complete, fresh session booting (FR-TOPIC-02).
   * Frontend clears the transcript and shows the preparing notice.
   */
  onTopicTransitionStart(): void;
  /**
   * Background maintenance was abandoned at a depth after repeated failures
   * (FR-CONSOL-09). Surfaced so the user knows memory is no longer being
   * organized, rather than discovering it much later.
   */
  onMaintenancePaused(info: MaintenancePausedInfo): void;
  /** Provider auth failure — inline card in chat (FR-AUTH-02). */
  onAuthError(event: AuthErrorEvent): void;
  onEndpointError(event: EndpointErrorEvent): void;
}
