// backends/custom-provider-auth.ts — auth health and re-key for custom
// providers (FR-PROVIDER-05).
//
// A custom provider is tracked like a cloud one: its credential state is part
// of `buildAuthStatus`, and the boot health check decides whether the user
// must act on it. Three states, three different user actions:
//
//   - a stored token the gateway rejects (401/403) → a re-key prompt in
//     Settings, exactly like an expired cloud OAuth token;
//   - no credential at all (a hand-edited models.json entry with no apiKey
//     and nothing in auth.json) → the boot gate shows the auth card (the SDK
//     filters the provider out of `getAvailable()`, so chat would fail on
//     the first message — FR-AUTH-02b parity);
//   - the keyless placeholder apiKey → a valid configured state. Never
//     probed, never gated: a local server may legitimately be registered
//     before it is ever started, and reachability is FR-PROVIDER-03's
//     concern, surfaced as a mid-session chat card, not a re-key prompt.
//
// A rejected token is distinguished from an unreachable endpoint
// structurally — the probe's `rejected` flag — not by string-matching, so an
// endpoint that is merely down never asks the user to fix a key that works.

import { readRegisteredProviderEntries } from "./custom-providers";
import { probeEndpoint } from "./endpoint-probe";
import { buddyModelsPath } from "./global-config";
import { defaultAuthPath } from "./provider-auth";
import { readStateFile } from "./state-file";

/** Auth-relevant state of one registered custom provider. */
export interface CustomProviderAuthState {
  id: string;
  baseUrl: string;
  api: string;
  /** A real token stored in auth.json under the provider id (pi-ai api_key shape). */
  storedKey?: string;
  /** The models.json entry carries an apiKey — the keyless placeholder counts. */
  hasFileKey: boolean;
}

/**
 * The auth state of every custom provider registered in a models.json file —
 * pure local config, no runtime and no network. Ids that collide with a Pi
 * built-in are never listed (a hand edit can reintroduce one; offering it
 * would re-attach the built-in's remote catalog).
 */
export function readCustomProviderAuthStates(
  modelsPath: string = buddyModelsPath(),
  authPath: string = defaultAuthPath(),
): CustomProviderAuthState[] {
  const entries = readRegisteredProviderEntries(modelsPath);
  if (!entries) return [];

  const auth = readStateFile<Record<string, unknown>>(authPath) ?? {};
  const states: CustomProviderAuthState[] = [];
  for (const [id, record] of Object.entries(entries)) {
    if (typeof record.baseUrl !== "string" || typeof record.api !== "string") continue;

    const stored = auth[id];
    const storedKey =
      typeof stored === "object" &&
      stored !== null &&
      (stored as { type?: unknown }).type === "api_key" &&
      typeof (stored as { key?: unknown }).key === "string"
        ? (stored as { key: string }).key
        : undefined;

    states.push({
      id,
      baseUrl: record.baseUrl,
      api: record.api,
      storedKey,
      hasFileKey: typeof record.apiKey === "string" && record.apiKey.trim() !== "",
    });
  }
  return states;
}

export interface CustomProviderHealthDeps {
  modelsPath?: string;
  authPath?: string;
  /** Injectable probe (tests). Defaults to the FR-PROVIDER-03 probe, which
   * uses the provider's own baseUrl and api shape. */
  probe?: typeof probeEndpoint;
  /** Bounded, so a stalled endpoint cannot hang the boot. */
  timeoutMs?: number;
}

/**
 * The custom-provider half of the boot health check: which registered custom
 * providers need the user to act on their credential. Returns their ids,
 * merged into the same `needsReauth` set the OAuth check feeds
 * (FR-AUTH-02b), so the boot gate and Settings treat them like cloud ones.
 */
export async function runCustomProviderHealthChecks(
  deps: CustomProviderHealthDeps = {},
): Promise<Set<string>> {
  const states = readCustomProviderAuthStates(deps.modelsPath, deps.authPath);
  const probe = deps.probe ?? probeEndpoint;
  const needsReauth = new Set<string>();

  for (const state of states) {
    if (state.storedKey === undefined) {
      // Keyless (file key) is a valid configured state — never probed, never
      // gated. No credential at all means chat fails on the first message.
      if (!state.hasFileKey) needsReauth.add(state.id);
      continue;
    }
    const result = await probe(state.baseUrl, state.api, state.storedKey, {
      timeoutMs: deps.timeoutMs,
    });
    // Only a rejection (401/403) is a key problem. An unreachable endpoint
    // is a different user action and FR-PROVIDER-03's to report.
    if (!result.ok && result.rejected) needsReauth.add(state.id);
  }

  return needsReauth;
}
