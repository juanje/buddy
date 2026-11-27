// backends/auth-status.ts — which providers Buddy can already talk to.
//
// Extracted out of agent-worker.ts's `main()`: the body of the `getAuthStatus`
// RPC handler touched nothing of the worker's own state, only the
// `ModelRuntime` it was handed.
//
// It asks two sources, and the second is not redundancy. `ModelRuntime`
// answers from an in-memory snapshot that only updates when its own
// `refresh()` completes — and that refresh is the call a stalled `pi.dev` can
// hang indefinitely (FR-SETUP-05). A user who signs in successfully while it
// is hung has a credential on disk and a runtime that has not noticed:
// reported from real use as a provider that worked, showed its models, and
// then disappeared from Settings for the rest of the session. Buddy's own
// auth.json is written by the login itself, so it knows first.

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

import type { AuthProviderStatus, AuthStatusResult, SetupConfig } from "../shared/api";
import type { CustomProviderAuthState } from "./custom-provider-auth";
import { fromPiProviderId, WIZARD_PI_PROVIDERS } from "../shared/provider-mapping";
import { readStoredCredential } from "./provider-auth";

export interface AuthStatusDeps {
  /** Buddy's own record of a stored credential. Injected for tests. */
  readCredential?: (piProviderId: string) => string | undefined;
  /** Pi provider ids that failed OAuth health check (FR-AUTH-01). */
  needsReauthProviders?: ReadonlySet<string>;
  /** Registered custom providers with their credential state (FR-PROVIDER-05).
   * Injected so tests stay off the developer's real ~/.buddy/models.json; the
   * worker passes `readCustomProviderAuthStates()`. */
  customProviders?: readonly CustomProviderAuthState[];
}

/** The setup wizard's and Settings' view of auth state for every provider. */
export function buildAuthStatus(runtime: ModelRuntime, deps: AuthStatusDeps = {}): AuthStatusResult {
  const readCredential = deps.readCredential ?? readStoredCredential;
  const needsReauthProviders = deps.needsReauthProviders ?? new Set<string>();

  const all = WIZARD_PI_PROVIDERS.map((piProviderId) => {
    const buddyProvider = fromPiProviderId(piProviderId);
    const status = runtime.getProviderAuthStatus(piProviderId);
    // Additive on purpose: the runtime knows about credential sources Buddy's
    // own store does not (runtime API keys, environment variables), so it is
    // never overruled — only supplemented when it has not caught up.
    const stored = status.configured ? undefined : readCredential(piProviderId);
    const needsReauth = needsReauthProviders.has(piProviderId);
    const hasAuth = !needsReauth && (status.configured || stored !== undefined);

    return {
      piProviderId,
      buddyProvider: buddyProvider ?? ("openai" as SetupConfig["provider"]),
      hasAuth,
      needsReauth: needsReauth || undefined,
      authType: hasAuth ? authTypeOf(runtime, piProviderId, status.configured, stored) : undefined,
    };
  }).filter((p) => p.buddyProvider);

  // Multiple Pi providers can map to the same Buddy provider (openai-codex and
  // openai both map to "openai"). Keep the entry that has auth; when both do,
  // keep the first (openai-codex / OAuth takes priority in the listing).
  const seen = new Map<string, (typeof all)[number]>();
  for (const entry of all) {
    const existing = seen.get(entry.buddyProvider);
    if (!existing || (!existing.hasAuth && entry.hasAuth)) {
      seen.set(entry.buddyProvider, entry);
    }
  }
  const providers: AuthProviderStatus[] = [...seen.values()];

  // FR-PROVIDER-05: custom providers are tracked like cloud ones, with their
  // credential state, so the boot gate and Settings decide on the same data.
  // A custom id can never equal a cloud buddyProvider id — those are Pi
  // built-ins, and a models.json entry reusing one is filtered out at read.
  for (const state of deps.customProviders ?? []) {
    const needsReauth = needsReauthProviders.has(state.id);
    const hasAuth = !needsReauth && (state.storedKey !== undefined || state.hasFileKey);
    providers.push({
      piProviderId: state.id,
      buddyProvider: state.id,
      hasAuth,
      needsReauth: needsReauth || undefined,
      // Keyless has no credential to name a type for; only a real stored
      // token is an api_key.
      authType: hasAuth && state.storedKey !== undefined ? "api_key" : undefined,
    });
  }

  return { providers };
}

function authTypeOf(
  runtime: ModelRuntime,
  piProviderId: string,
  runtimeKnows: boolean,
  stored: string | undefined,
): "oauth" | "api_key" {
  if (runtimeKnows) return runtime.isUsingOAuth(piProviderId) ? "oauth" : "api_key";
  // Falling back to the stored entry, whose shape is `{ "type": "oauth" | ... }`.
  return stored !== undefined && /"type"\s*:\s*"oauth"/.test(stored) ? "oauth" : "api_key";
}
