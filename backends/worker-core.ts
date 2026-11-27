// backends/worker-core.ts — Testable core of the worker.
// Wraps a Pi session behind the WorkerAPI RPC surface and forwards session
// events to the frontend. The real entry point (agent-worker.ts) wires a real
// Pi AgentSession here; BDD tests wire a fake session that emits the same
// event shapes.

import type { AgentEvent, ChatWorkerAPI, FrontendAPI, PromptOptions } from "../shared/api";
import type { SessionLifecycle } from "./session-lifecycle";
import type { UsageTracker } from "./usage-tracker";
import { extractAuthErrorFromEvents, toAuthErrorEvent } from "./auth-error";
import { isEndpointUnreachableMessage } from "./endpoint-errors";
import { logEvent } from "./app-logger";

/**
 * What the session core itself implements. Permission resolution lives in
 * the worker entry point (it owns the pending-request map), so it is
 * excluded here and composed into the RPC surface there.
 */
export type SessionWorkerAPI = Omit<
  ChatWorkerAPI,
  "resolvePermission" | "dismissDeferredItems" | "newTopic" | "wrapUp"
> & {
  setModel(model: unknown): Promise<void>;
};

/**
 * Structural subset of Pi's AgentSession that the worker core needs.
 * Verified against @earendil-works/pi-coding-agent 0.84.x AgentSession:
 *   prompt(text) → Promise<void>, abort() → Promise<void>,
 *   subscribe(listener) → unsubscribe, isStreaming getter, dispose().
 */
export interface PiSessionLike {
  prompt(text: string, options?: unknown): Promise<void>;
  abort(): Promise<void>;
  subscribe(listener: (event: AgentEvent) => void): () => void;
  setModel(model: unknown): Promise<void>;
  readonly isStreaming: boolean;
  dispose(): void;
}

export interface WorkerCoreOptions {
  lifecycle?: SessionLifecycle;
  usageTracker?: UsageTracker;
  /** Buddy root dir for auth_error app log events (FR-AUTH-02). */
  rootDir?: string;
  /**
   * The endpoint URL of the active custom provider (FR-PROVIDER-03), used to
   * name the destination when the endpoint fails mid-session. Returns
   * undefined for built-in providers.
   */
  resolveEndpointUrl?: () => string | undefined;
  /** Registered custom provider ids (FR-PROVIDER-05), so a gateway's auth
   * failure is attributed to it instead of a cloud heuristic. */
  customProviderIds?: readonly string[];
}

export interface WorkerCore {
  api: SessionWorkerAPI;
  /** Live Pi session — used for hidden closure prompts (FR-TOPIC-03). */
  session: PiSessionLike;
  dispose(): void;
  isStreaming(): boolean;
}

export function createWorkerCore(
  session: PiSessionLike,
  frontend: FrontendAPI,
  options?: WorkerCoreOptions,
): WorkerCore {
  const lifecycle = options?.lifecycle;
  const usageTracker = options?.usageTracker;
  const rootDir = options?.rootDir;
  const unsubscribe = session.subscribe((event) => {
    usageTracker?.recordFromEvent(event);
    void lifecycle?.handleEvent(event);
    if (event.type === "message_end") {
      const authMessage = extractAuthErrorFromEvents([event]);
      if (authMessage) {
        const authError = toAuthErrorEvent(authMessage, options?.customProviderIds);
        if (rootDir) {
          logEvent(rootDir, {
            event: "auth_error",
            provider: authError.provider,
            message: authError.message,
          });
        }
        try {
          frontend.onAuthError(authError);
        } catch (err) {
          console.error("[worker-core] onAuthError RPC failed:", err);
        }
      } else {
        // FR-PROVIDER-03: an endpoint that goes down mid-session must degrade
        // visibly, not hang. Auth errors are handled above — a network failure
        // is a different user action (start the server vs fix the key).
        const message = (event as { message?: { errorMessage?: string } }).message?.errorMessage;
        const url = message && isEndpointUnreachableMessage(message) ? options?.resolveEndpointUrl?.() : undefined;
        if (message && url) {
          if (rootDir) {
            logEvent(rootDir, { event: "endpoint_error", url, message });
          }
          try {
            frontend.onEndpointError({ url, message });
          } catch (err) {
            console.error("[worker-core] onEndpointError RPC failed:", err);
          }
        }
      }
    }
    frontend.onAgentEvent(event);
  });

  const api: SessionWorkerAPI = {
    async prompt(text: string, _options?: PromptOptions): Promise<void> {
      lifecycle?.recordUserPrompt();
      const piOptions = _options?.images ? { images: _options.images } : undefined;
      await session.prompt(text, piOptions);
    },

    async abort(): Promise<void> {
      await session.abort();
    },

    async setModel(model: unknown): Promise<void> {
      await session.setModel(model);
    },

    async shutdown(): Promise<void> {
      if (session.isStreaming) {
        await session.abort();
      }
      await lifecycle?.flush();
      await lifecycle?.shutdown();
      session.dispose();
    },
  };

  return {
    api,
    session,
    dispose() {
      unsubscribe();
    },
    isStreaming() {
      return session.isStreaming;
    },
  };
}
