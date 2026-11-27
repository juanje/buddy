// backends/provider-list.ts — the selectable provider list (FR-PROVIDER-02).
//
// The Settings provider dropdown is built from this list — authenticated
// cloud providers plus registered custom providers — and not derived from the
// model list. That distinction is the FR-SETTINGS-03 known defect: any
// authenticated provider absent from the model list had no <option>, so the
// dropdown named a provider the user was not using.

import type { AuthStatusResult, ProviderListResult } from "../shared/api";
import { listRegisteredCustomProviders } from "./custom-providers";
import { buddyModelsPath } from "./global-config";

/**
 * Build the provider list. `authStatus` answers which cloud providers have a
 * credential; the custom providers come from models.json, where registration
 * itself configured them (token or placeholder apiKey).
 */
export function buildProviderList(
  authStatus: AuthStatusResult,
  deps: { modelsPath?: string } = {},
): ProviderListResult {
  const cloud = authStatus.providers
    .filter((p) => p.hasAuth)
    .map((p) => ({ id: p.buddyProvider, kind: "cloud" as const, hasAuth: true }));
  const custom = listRegisteredCustomProviders(deps.modelsPath ?? buddyModelsPath()).map((p) => ({
    id: p.id,
    label: p.name ?? p.id,
    kind: "custom" as const,
    hasAuth: true,
  }));
  return { providers: [...cloud, ...custom] };
}
