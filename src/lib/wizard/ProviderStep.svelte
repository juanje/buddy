<script lang="ts">
  import type { SetupController } from "../setup-controller";
  import { providerLabel } from "../settings-controller";
  import ProviderAuthForm from "../ProviderAuthForm.svelte";
  import { t } from "../i18n";
  import "./wizard-shared.css";

  let {
    controller,
    apiKeyInput = $bindable(""),
    baseUrlInput = $bindable(""),
    onBack,
  }: {
    controller: SetupController;
    apiKeyInput?: string;
    baseUrlInput?: string;
    onBack?: () => void;
  } = $props();

  const provider = $derived(controller.provider);
  const customProviders = $derived(controller.customProviders);
  const needsBaseUrl = $derived(controller.needsBaseUrl);
  const keyCheck = $derived(controller.keyCheck);
  const validatingKey = $derived(controller.validatingKey);
  const oauthLoggingIn = $derived(controller.oauthLoggingIn);
  const oauthError = $derived(controller.oauthError);
  const showApiKey = $derived(controller.showApiKey);

  // "custom" (OpenAI-compatible endpoints) is deliberately absent — FR-PROVIDER-01.
  // The wizard accepted it and the key validated against the endpoint, but the
  // base URL was never persisted anywhere the model runtime could read it, so
  // the session ended up with a credential and no address. Offering a choice
  // that cannot work is worse than not offering it. The backend keeps its half
  // (validation, probing, storage) for when the rest lands.
  const PROVIDERS: Array<{ id: "openai" | "anthropic" | "google"; recommended?: boolean }> = [
    { id: "openai", recommended: true },
    { id: "anthropic" },
    { id: "google" },
  ];

  async function signInOAuth() {
    await controller.loginOAuth();
    if (controller.read(controller.authReady)) {
      controller.next();
    }
  }

  async function submitKeyAndContinue() {
    await controller.submitApiKey(apiKeyInput, $needsBaseUrl ? baseUrlInput : undefined);
    if (controller.read(controller.keyCheck)?.valid) {
      controller.next();
    }
  }

  // FR-PROVIDER-01: secondary "custom API" path, below the cloud providers —
  // never the default choice, but available at first setup. The file is
  // picked with the native dialog and read worker-side.
  let customApiToken = "";
  let pickedModelsJsonPath: string | undefined = undefined;

  async function pickModelsJson() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        title: $t.customApiImport,
        filters: [{ name: "models.json", extensions: ["json"] }],
      });
      if (typeof selected === "string") pickedModelsJsonPath = selected;
    } catch {
      // Not in Tauri or dialog unavailable — no-op in browser dev.
    }
  }

  async function importCustomApi() {
    if (!pickedModelsJsonPath) return;
    const ok = await controller.importCustomProviders(pickedModelsJsonPath, customApiToken || undefined);
    if (ok) {
      pickedModelsJsonPath = undefined;
      customApiToken = "";
    }
  }
</script>

<h2>{$t.providerTitle}</h2>
<p class="muted">{$t.providerHint}</p>
<div class="providers">
  {#each PROVIDERS as p (p.id)}
    <button
      class:selected={$provider === p.id}
      onclick={() => controller.selectProvider(p.id)}
    >
      {providerLabel(p.id, $t)}
      {#if p.recommended}
        <span class="badge">{$t.modelRecommended}</span>
      {/if}
    </button>
  {/each}
</div>

{#if $customProviders.length > 0}
  <!-- FR-PROVIDER-02: providers registered by import appear alongside the
       cloud providers. Selecting one needs no credential step — registration
       configured it — so the auth form below is not shown for them. -->
  <div class="providers custom-providers">
    {#each $customProviders as p (p.id)}
      <button
        class:selected={$provider === p.id}
        onclick={() => controller.selectProvider(p.id)}
      >
        {p.label ?? p.id}
      </button>
    {/each}
  </div>
{/if}

{#if $provider && !$customProviders.some((p) => p.id === $provider)}
  <ProviderAuthForm
    provider={$provider}
    showApiKey={$showApiKey}
    loggingIn={$oauthLoggingIn || $validatingKey}
    error={$oauthError || ($keyCheck && !$keyCheck.valid ? $keyCheck.error : null)}
    needsBaseUrl={$needsBaseUrl}
    bind:apiKeyInput
    bind:baseUrlInput
    onOAuthClick={signInOAuth}
    onSubmitKey={submitKeyAndContinue}
    onToggleMode={(show) => controller.setShowApiKey(show)}
  />
{/if}

<div class="custom-api">
  <p class="muted">{$t.customApiImportHint}</p>
  <button type="button" class="ghost" onclick={pickModelsJson}>
    {$t.customApiImport}
  </button>
  {#if pickedModelsJsonPath}
    <label>
      {$t.customApiToken}
      <input type="password" bind:value={customApiToken} />
    </label>
    <button type="button" onclick={importCustomApi}>{$t.customApiImportButton}</button>
  {/if}
  {#if controller.read(controller.customImportError)}
    <p class="muted" role="alert">{controller.read(controller.customImportError)}</p>
  {/if}
</div>

{#if onBack}
  <div class="actions">
    <button type="button" class="ghost" onclick={onBack}>{$t.wizardBack}</button>
  </div>
{/if}

<style>
  .muted {
    color: var(--muted);
    font-size: 13px;
  }
  .providers {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: center;
  }
  .providers button {
    border: 1px solid var(--border);
    background: var(--bg-secondary);
    color: var(--fg);
    border-radius: 8px;
    padding: 8px 16px;
    cursor: pointer;
    font-size: 14px;
  }
  .providers button.selected {
    border-color: var(--accent);
    outline: 2px solid var(--accent);
  }
  .custom-providers {
    margin-top: 8px;
  }
  .actions {
    margin-top: 12px;
  }
  .custom-api {
    margin-top: 16px;
    display: grid;
    gap: 8px;
    justify-items: center;
  }
  .custom-api label {
    display: grid;
    gap: 4px;
    font-size: 13px;
  }
</style>
