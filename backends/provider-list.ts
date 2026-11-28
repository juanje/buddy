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
 *
 * A custom provider can also appear in `authStatus` — FR-PROVIDER-05 made
 * `buildAuthStatus` report custom providers with `hasAuth: true` — so the
 * cloud half must exclude registered custom ids or they would be listed
 * twice. The Settings dropdown renders a keyed each: a duplicated id throws
 * at render time and takes the whole modal down.
 */
export function buildProviderList(
  authStatus: AuthStatusResult,
  deps: { modelsPath?: string } = {},
): ProviderListResult {
  const custom = listRegisteredCustomProviders(deps.modelsPath ?? buddyModelsPath());
  const customIds = new Set(custom.map((p) => p.id));
  const cloud = authStatus.providers
    .filter((p) => p.hasAuth && !customIds.has(p.buddyProvider))
    .map((p) => ({ id: p.buddyProvider, kind: "cloud" as const, hasAuth: true }));
  const customEntries = custom.map((p) => ({
    id: p.id,
    label: p.name ?? p.id,
    kind: "custom" as const,
    hasAuth: true,
  }));
  return { providers: [...cloud, ...customEntries] };
}
