// shared/provider-mapping.ts — Buddy provider ids ↔ Pi SDK provider ids (FR-SETUP-05).

import type { CloudProviderId, SetupProviderId } from "./api";

export type AuthType = "api_key" | "oauth";

/**
 * Pi SDK provider id for each Buddy provider id.
 *
 * OpenAI has two Pi providers: `openai-codex` (OAuth via ChatGPT Plus/Pro) and
 * `openai` (direct API key via api.openai.com). Pass `authType` to pick the
 * right one; omitting it defaults to `openai-codex` for backward compat.
 *
 * A custom provider id (FR-PROVIDER-02) is returned as-is: it already is the
 * Pi provider id, because registration wrote it to ~/.buddy/models.json.
 */
export function toPiProviderId(provider: SetupProviderId, authType?: AuthType): string {
  switch (provider) {
    case "openai":
      return authType === "api_key" ? "openai" : "openai-codex";
    default:
      return provider;
  }
}

/** Map Pi auth.json key back to Buddy provider id. Built-ins only; a custom provider id maps to itself. */
export function fromPiProviderId(piProviderId: string): CloudProviderId | undefined {
  switch (piProviderId) {
    case "openai-codex":
    case "openai":
      return "openai";
    case "anthropic":
      return "anthropic";
    case "google":
      return "google";
    default:
      return undefined;
  }
}

/** Pi provider ids checked for auth status in the wizard. */
export const WIZARD_PI_PROVIDERS = ["openai-codex", "openai", "anthropic", "google"] as const;
