// backends/endpoint-errors.ts — classifying endpoint network failures
// (FR-PROVIDER-03).
//
// Node's fetch surfaces every one of these as `TypeError: fetch failed`, which
// tells the user nothing. The real cause sits on `err.cause` (sometimes nested
// one level deeper), so classification walks that chain and looks at both
// `code` and the message. Each classified failure gets a message that names
// the endpoint URL, because "connection refused" and "check your API key"
// call for opposite user actions.

/** Why the endpoint could not be reached. */
export type EndpointFailureKind = "refused" | "dns" | "timeout";

/** Walk an error and its cause chain, returning the first matching kind. */
export function classifyEndpointError(error: unknown): EndpointFailureKind | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (current instanceof Error || typeof current === "object") {
      const err = current as { name?: string; message?: string; code?: string; cause?: unknown };
      const text = `${err.name ?? ""} ${err.message ?? ""} ${err.code ?? ""}`;
      if (err.name === "TimeoutError" || err.name === "AbortError") return "timeout";
      if (/ETIMEDOUT|timed?\s*out/i.test(text)) return "timeout";
      if (/ECONNREFUSED|connection\s*refused/i.test(text)) return "refused";
      if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|could\s*not\s*resolve/i.test(text)) return "dns";
      current = err.cause;
      continue;
    }
    break;
  }
  return undefined;
}

/** A message that names the endpoint and says why it could not be reached. */
export function endpointUnreachableMessage(kind: EndpointFailureKind, url: string): string {
  switch (kind) {
    case "refused":
      return `Could not reach ${url} — the connection was refused. Check that the server is running at ${url}.`;
    case "dns":
      return `Could not resolve the address of ${url}. Check the base URL in models.json.`;
    case "timeout":
      return `${url} did not respond. The endpoint may be down or too slow — check that the server is running at ${url}.`;
  }
}

/**
 * Whether a provider error message (as the SDK reports it on a message_end
 * with stopReason "error") is a network failure rather than an auth one.
 * Auth errors are checked first by the caller (FR-AUTH-02), so this never
 * has to be exhaustive about them.
 */
export function isEndpointUnreachableMessage(message: string): boolean {
  return /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|connection refused|connection reset|socket hang up|network error|timed?\s*out/i.test(
    message,
  );
}
