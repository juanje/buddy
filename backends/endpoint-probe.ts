// backends/endpoint-probe.ts — probing a custom provider's own endpoint
// (FR-PROVIDER-03).
//
// The probe uses the provider's own `baseUrl` and `api` from models.json, not
// a generic OpenAI-shaped request: an `anthropic-messages` gateway answers a
// different auth header, and probing it OpenAI-style reports a working
// endpoint as broken. It reaches for the model-listing endpoint (`/models`)
// because that authenticates the key without spending tokens.
//
// `getAvailable()` makes no network request for a custom provider, so this
// probe is the only thing that can tell the user their local server is not
// running before they find out mid-chat.

import { PROVIDER_REQUEST_TIMEOUT_MS } from "../shared/defaults";
import { classifyEndpointError, endpointUnreachableMessage } from "./endpoint-errors";

export type EndpointProbeResult =
  | { ok: true }
  | { ok: false; error: string; /** FR-PROVIDER-05: 401/403 — the key was rejected, not the endpoint lost. */ rejected?: boolean };

export interface ProbeEndpointOptions {
  /** NFR-REL-09: bounded, so a stalled endpoint cannot hang the wizard. */
  timeoutMs?: number;
  /** Injectable fetch for tests (DNS failures are machine-dependent). */
  fetchFn?: typeof fetch;
}

/** The headers an endpoint of this api type expects for authentication. */
function authHeaders(api: string, apiKey: string): Record<string, string> {
  if (api === "anthropic-messages") {
    return { "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
  }
  return { authorization: `Bearer ${apiKey}` };
}

/**
 * Probe `baseUrl` with the auth shape its `api` implies. The URL is named in
 * every failure message, and an unreachable endpoint is never confused with a
 * rejected token — they call for different user actions.
 */
export async function probeEndpoint(
  baseUrl: string,
  api: string,
  apiKey: string,
  options: ProbeEndpointOptions = {},
): Promise<EndpointProbeResult> {
  const url = `${baseUrl.replace(/\/+$/, "")}/models`;
  const fetchFn = options.fetchFn ?? fetch;
  try {
    const res = await fetchFn(url, {
      headers: authHeaders(api, apiKey),
      // NFR-REL-09: bounded. The wizard runs this behind a spinner with no way
      // to cancel, so an endpoint that accepts the connection and then says
      // nothing must not hang the setup indefinitely.
      signal: AbortSignal.timeout(options.timeoutMs ?? PROVIDER_REQUEST_TIMEOUT_MS),
    });
    if (res.ok) return { ok: true };
    // 401/403 is a key problem, not a reachability problem — different user
    // action. Any other answer (including 404 from gateways that do not
    // implement /models) still proves the endpoint is up.
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        rejected: true,
        error: `The endpoint at ${baseUrl} rejected the token (HTTP ${res.status}). Check the token and try again.`,
      };
    }
    if (res.status === 404) return { ok: true };
    return { ok: false, error: `The endpoint at ${baseUrl} answered with HTTP ${res.status}.` };
  } catch (err) {
    const kind = classifyEndpointError(err);
    if (kind) return { ok: false, error: endpointUnreachableMessage(kind, baseUrl) };
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Could not reach ${baseUrl}: ${detail}` };
  }
}
