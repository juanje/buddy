// shared/provider-constants.ts — Provider setup constants (wizard + settings).

import type { CloudProviderId, SetupProviderId } from "./api";

/** Default wizard provider (ChatGPT OAuth — primary target user). */
export const DEFAULT_SETUP_PROVIDER: SetupProviderId = "openai";

/** Whether the provider supports browser OAuth via Pi SDK. */
export function supportsOAuth(provider: SetupProviderId): boolean {
  return provider === "openai" || provider === "anthropic";
}

/** The built-in cloud providers. */
export const CLOUD_PROVIDER_IDS: readonly CloudProviderId[] = ["anthropic", "openai", "google"];

/** False for a custom provider id registered in models.json (FR-PROVIDER-02). */
export function isCloudProvider(provider: string): provider is CloudProviderId {
  return (CLOUD_PROVIDER_IDS as readonly string[]).includes(provider);
}
