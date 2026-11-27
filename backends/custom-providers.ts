// backends/custom-providers.ts — register custom providers by importing a
// Pi-format models.json (FR-PROVIDER-01).
//
// A custom provider is any provider defined in ~/.buddy/models.json instead of
// the SDK's built-in catalog: a hosted internal API gateway or a local model
// server. The file stays user-editable; Buddy only ever merges into it by id
// and never removes an entry it did not write.
//
// Two facts from the FR's research notes shape this module:
//   - A keyless endpoint still needs a credential or `getAvailable()` filters
//     the provider out (a silent empty dropdown). The fix is a literal
//     placeholder `apiKey` in models.json, never a fabricated auth.json entry.
//   - Reload is SDK-version-dependent: `refresh()` does not re-read
//     models.json on ≤0.80.x, where `reloadConfig()` must be called instead;
//     `reloadConfig` is gone by 0.82.x. Feature-detect, and surface
//     `runtime.getError()` — a malformed provider is dropped silently
//     otherwise.

import { getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import { readFileSync } from "node:fs";

import type { CustomProviderImportResult } from "../shared/api";
import { AUTH_FILE_MODE } from "../shared/defaults";
import { defaultAuthPath } from "./provider-auth";
import { buddyModelsPath } from "./global-config";
import { updateStateFile } from "./state-file";
import { assertSafeProviderBaseUrl, type DnsLookupFn } from "./url-safety";
import { probeEndpoint } from "./endpoint-probe";

/**
 * Placeholder credential for keyless endpoints. Any literal works — the
 * endpoint ignores it — but it must exist in models.json or the SDK treats the
 * provider as unauthenticated. A real key in auth.json takes precedence.
 */
export const KEYLESS_PLACEHOLDER_API_KEY = "local";

/**
 * Compat flags most local model servers need (Ollama, oMLX, vLLM, LM Studio).
 * Without `supportsDeveloperRole: false` the system prompt goes out as a
 * "developer" role the server does not understand and the model ignores
 * AGENTS.md; without the rest, requests fail or stream oddly.
 *
 * Applied only to providers whose baseUrl is a loopback or LAN address and
 * that arrive without compat flags of their own — a hosted gateway serves the
 * real API and must not be downgraded.
 */
export const LOCAL_SERVER_COMPAT = {
  supportsDeveloperRole: false,
  supportsReasoningEffort: false,
  supportsUsageInStreaming: false,
  maxTokensField: "max_tokens",
  supportsStrictMode: false,
  supportsStore: false,
} as const;

const SUPPORTED_APIS = ["openai-completions", "openai-responses", "anthropic-messages"] as const;

/** The runtime surface the import needs. The worker passes its live one. */
export interface ImportRuntimeLike {
  /** Pi SDK ≥0.82.x: re-reads models.json. */
  refresh?(options?: unknown): Promise<unknown>;
  /** Pi SDK ≤0.80.x only: re-reads models.json. Removed in 0.82.x. */
  reloadConfig?(): Promise<unknown>;
  /** Non-empty when the runtime dropped a malformed provider. */
  getError?(): string | undefined;
  getProviders?(): readonly { id: string }[];
}

type JsonRecord = Record<string, unknown>;

export interface ImportOptions {
  token?: string;
  modelsPath?: string;
  authPath?: string;
  lookupFn?: DnsLookupFn;
  runtime?: ImportRuntimeLike;
  /** FR-PROVIDER-03: bounded probe timeout (tests inject a short one). */
  probeTimeoutMs?: number;
  /** FR-PROVIDER-03: injectable fetch for the endpoint probe (DNS tests). */
  endpointFetch?: typeof fetch;
}

/** Loopback or RFC1918 — the addresses a local model server lives at. */
function isLocalServerHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1") return true;
  if (/^127\./.test(host)) return true;
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (!match) return false;
  const [a, b] = [Number(match[1]), Number(match[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Validate everything before anything is written: the file parses, every
 * provider has a `baseUrl` and a supported `api`, every model has an `id` and
 * a `contextWindow` (its omission silently defaults to 128k and is the root
 * cause of phantom writes on local models), no provider id collides with a
 * Pi built-in (a collision merges with the built-in and re-attaches its remote
 * catalog), and the destination passes the NFR-SEC-18 provider-URL rules —
 * which allow loopback and LAN precisely for the local-server case.
 *
 * Returns every problem found, so one import tells the user all of them.
 */
async function validateProvidersFile(
  raw: string,
  options: ImportOptions,
): Promise<{ problems: string[]; providers: Record<string, JsonRecord> }> {
  const problems: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { problems: [`The file is not valid JSON: ${String(error)}`], providers: {} };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { problems: ["The file must be a JSON object."], providers: {} };
  }
  const providers = (parsed as JsonRecord).providers;
  if (
    typeof providers !== "object" ||
    providers === null ||
    Array.isArray(providers) ||
    Object.keys(providers).length === 0
  ) {
    return { problems: ['The file has no "providers" object with at least one provider.'], providers: {} };
  }

  const builtins = new Set<string>(getBuiltinProviders() as unknown as string[]);
  const validated: Record<string, JsonRecord> = {};

  for (const [id, entry] of Object.entries(providers as Record<string, unknown>)) {
    if (builtins.has(id)) {
      problems.push(
        `Provider id "${id}" collides with a built-in Pi provider. Rename it in models.json — a collision merges with the built-in instead of replacing it.`,
      );
      continue;
    }
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      problems.push(`Provider "${id}" must be an object.`);
      continue;
    }
    const record = entry as JsonRecord;
    const baseUrl = record.baseUrl;
    if (typeof baseUrl !== "string" || baseUrl.trim() === "") {
      problems.push(`Provider "${id}" has no baseUrl.`);
      continue;
    }
    if (typeof record.api !== "string" || !SUPPORTED_APIS.includes(record.api as never)) {
      problems.push(
        `Provider "${id}" has api "${String(record.api)}"; it must be one of ${SUPPORTED_APIS.join(", ")}.`,
      );
      continue;
    }
    const models = record.models;
    if (!Array.isArray(models) || models.length === 0) {
      problems.push(`Provider "${id}" has no models.`);
      continue;
    }
    let modelsOk = true;
    for (const model of models) {
      if (typeof model !== "object" || model === null) {
        problems.push(`Provider "${id}" has a model that is not an object.`);
        modelsOk = false;
        break;
      }
      const m = model as JsonRecord;
      if (typeof m.id !== "string" || m.id.trim() === "") {
        problems.push(`Provider "${id}" has a model without an id.`);
        modelsOk = false;
      }
      // contextWindow is not optional metadata: the SDK default of 128000
      // means compaction never fires on a local model whose effective quality
      // window is ~32k, and context saturation causes phantom writes.
      if (typeof m.contextWindow !== "number" || !Number.isFinite(m.contextWindow) || m.contextWindow <= 0) {
        problems.push(
          `Model "${String(m.id ?? "?")}" of provider "${id}" has no contextWindow. Set it explicitly — the default of 128000 causes phantom writes on local models.`,
        );
        modelsOk = false;
      }
    }
    if (!modelsOk) continue;

    try {
      const url = await assertSafeProviderBaseUrl(baseUrl, options.lookupFn);
      validated[id] = { ...record, __localServer: isLocalServerHostname(url.hostname) };
    } catch (error) {
      problems.push(`Provider "${id}": ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { problems, providers: validated };
}

/**
 * Register every provider in a models.json file's text.
 *
 * Validation runs first and nothing is written when it fails. Validated
 * providers are merged into ~/.buddy/models.json by id (an import replaces the
 * entry with the same id and leaves every other entry alone), the token — when
 * there is one — goes to auth.json under each imported provider id, and the
 * runtime is refreshed so the provider is usable without a restart.
 */
export async function importCustomProvidersFile(
  raw: string,
  options: ImportOptions = {},
): Promise<CustomProviderImportResult> {
  const modelsPath = options.modelsPath ?? buddyModelsPath();
  const authPath = options.authPath ?? defaultAuthPath();

  const { problems, providers } = await validateProvidersFile(raw, options);
  if (problems.length > 0 || Object.keys(providers).length === 0) {
    return { ok: false, error: problems.join(" ") || "No valid providers in the file." };
  }

  // FR-PROVIDER-03: when a token arrives, validate it against each
  // provider's own endpoint before anything is written. A refused
  // connection, a DNS failure and a timeout each get a message that names
  // the endpoint — never Node's "fetch failed" — and a rejected token is
  // reported as a key problem, not an unreachable one. A keyless import
  // stays network-free: a local server may legitimately be registered
  // before it is ever started.
  if (options.token !== undefined) {
    for (const [id, entry] of Object.entries(providers)) {
      const probe = await probeEndpoint(
        entry.baseUrl as string,
        entry.api as string,
        options.token,
        { timeoutMs: options.probeTimeoutMs, fetchFn: options.endpointFetch },
      );
      if (!probe.ok) {
        return { ok: false, error: `Provider "${id}": ${probe.error}` };
      }
    }
  }

  const ids = Object.keys(providers);

  try {
    updateStateFile<{ providers?: Record<string, JsonRecord> }>(
      modelsPath,
      (current) => {
        const existing = current?.providers ?? {};
        const next: Record<string, JsonRecord> = { ...existing };
        for (const [id, entry0] of Object.entries(providers)) {
          const { __localServer, ...entry } = entry0 as JsonRecord & { __localServer?: boolean };
          if (__localServer && entry.compat === undefined) {
            entry.compat = { ...LOCAL_SERVER_COMPAT };
          }
          if (entry.apiKey === undefined && options.token === undefined) {
            entry.apiKey = KEYLESS_PLACEHOLDER_API_KEY;
          }
          next[id] = entry;
        }
        return { ...current, providers: next };
      },
      // models.json is meant to be user-editable, so it does not get the
      // 0600 state-file mode — but it still gets the atomic, locked write.
      { mode: 0o644 },
    );
  } catch (error) {
    return {
      ok: false,
      error: `Could not update ${modelsPath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (options.token !== undefined) {
    try {
      updateStateFile<Record<string, unknown>>(
        authPath,
        (current) => {
          const next = { ...(current ?? {}) };
          for (const id of ids) {
            next[id] = { type: "api_key", key: options.token };
          }
          return next;
        },
        { mode: AUTH_FILE_MODE },
      );
    } catch (error) {
      return {
        ok: false,
        error: `Could not update ${authPath}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  const runtimeError = await refreshAndVerify(options.runtime, ids);
  if (runtimeError) return { ok: false, error: runtimeError };

  return { ok: true, providers: ids };
}

/**
 * Reload the runtime's view of models.json, feature-detected: `reloadConfig`
 * on Pi SDK ≤0.80.x (where `refresh()` does not re-read the file),
 * `refresh()` on ≥0.82.x (where `reloadConfig` is gone). Then surface
 * `getError()` and any provider the refresh dropped — a malformed provider
 * disappears from `getProviders()` without any other signal.
 */
async function refreshAndVerify(
  runtime: ImportRuntimeLike | undefined,
  ids: string[],
): Promise<string | undefined> {
  if (!runtime) return undefined;
  const versioned = runtime as { reloadConfig?: () => Promise<unknown>; refresh?: () => Promise<unknown> };
  if (typeof versioned.reloadConfig === "function") {
    await versioned.reloadConfig();
  } else if (typeof versioned.refresh === "function") {
    await versioned.refresh();
  }
  const error = runtime.getError?.();
  if (error) return `The model runtime rejected the configuration: ${error}`;
  if (runtime.getProviders) {
    const present = new Set(runtime.getProviders().map((p) => p.id));
    const missing = ids.filter((id) => !present.has(id));
    if (missing.length > 0) {
      return `The model runtime dropped these providers after the import: ${missing.join(", ")}.`;
    }
  }
  return undefined;
}

/** Read a models.json file chosen by the user and register its providers. */
export function readModelsJsonFile(path: string): string {
  return readFileSync(path, "utf8");
}

/**
 * The parsed, non-builtin provider entries of a models.json file — the one
 * reader every local-config query of the registry goes through. Returns
 * undefined when the file cannot be read or parsed. Ids that collide with
 * a Pi built-in are never returned, and neither are entries that are not
 * objects: a hand edit can reintroduce either, and treating one as a custom
 * provider would re-attach the built-in's remote catalog.
 */
export function readRegisteredProviderEntries(
  modelsPath: string,
): Record<string, JsonRecord> | undefined {
  let raw: string;
  try {
    raw = readFileSync(modelsPath, "utf8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const providers =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as { providers?: unknown }).providers
      : undefined;
  if (typeof providers !== "object" || providers === null || Array.isArray(providers)) {
    return undefined;
  }
  const builtins = new Set<string>(getBuiltinProviders() as unknown as string[]);
  const entries: Record<string, JsonRecord> = {};
  for (const [id, entry] of Object.entries(providers as Record<string, unknown>)) {
    if (builtins.has(id)) continue;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    entries[id] = entry as JsonRecord;
  }
  return entries;
}

/**
 * The endpoint URL of a registered custom provider (FR-PROVIDER-03), used to
 * name the destination when the endpoint fails mid-session. Pure local
 * config: no runtime, no network. Returns undefined for built-in providers
 * and anything not registered.
 */
export function registeredProviderBaseUrl(
  providerId: string,
  modelsPath: string = buddyModelsPath(),
): string | undefined {
  const entry = readRegisteredProviderEntries(modelsPath)?.[providerId];
  const baseUrl = entry?.baseUrl;
  return typeof baseUrl === "string" ? baseUrl : undefined;
}

/** A custom provider registered in a models.json file (FR-PROVIDER-02). */
export interface RegisteredCustomProvider {
  id: string;
  /** The provider's display name from models.json, when it has one. */
  name?: string;
}

/**
 * The custom providers registered in a models.json file — pure local config,
 * no runtime and no network. Ids that collide with a Pi built-in are never
 * listed: a hand edit could reintroduce one, and offering it as a custom
 * provider would re-attach the built-in's remote catalog.
 */
export function listRegisteredCustomProviders(modelsPath: string = buddyModelsPath()): RegisteredCustomProvider[] {
  const entries = readRegisteredProviderEntries(modelsPath);
  if (!entries) return [];
  const listed: RegisteredCustomProvider[] = [];
  for (const [id, entry] of Object.entries(entries)) {
    const name = typeof entry.name === "string" ? entry.name : undefined;
    listed.push({ id, name });
  }
  return listed;
}
