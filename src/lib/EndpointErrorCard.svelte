<script lang="ts">
  import { t } from "./i18n";
  import type { EndpointErrorCard } from "./chat-controller";

  let {
    card,
    onDismiss,
  }: {
    card: EndpointErrorCard;
    onDismiss: () => void;
  } = $props();
</script>

<div class="endpoint-error-card" role="alert">
  <p class="title">{$t.endpointErrorCardTitle}</p>
  <p class="detail">{$t.endpointErrorCardBody.replace("{url}", card.url)}</p>
  <div class="actions">
    <button type="button" class="dismiss" onclick={onDismiss} title={$t.endpointErrorCardDismiss}>
      ×
    </button>
  </div>
</div>

<style>
  .endpoint-error-card {
    margin: 8px 16px;
    padding: 12px 16px;
    border: 1px solid var(--border);
    border-left: 3px solid var(--abort);
    border-radius: 10px;
    background: var(--bg-secondary);
    font-size: 14px;
  }
  .title {
    font-weight: 600;
    margin-bottom: 6px;
    color: var(--abort);
  }
  .detail {
    margin-bottom: 10px;
    color: var(--fg);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .actions button.dismiss {
    background: none;
    border: none;
    color: var(--muted);
    cursor: pointer;
    font-size: 18px;
    padding: 2px 8px;
    border-radius: 4px;
  }
  .actions button.dismiss:hover {
    background: var(--border);
    color: var(--fg);
  }
</style>
