// src/lib/chat-controller.ts — framework-agnostic chat logic.
// Svelte components are thin views over these stores; BDD step definitions
// drive this controller directly. Built out feature by feature:
//   FR-CHAT-02 input/send
//   FR-CHAT-01 streaming display (token-by-token + typing indicator)
//   FR-CHAT-03 abort generation (button + Escape, partial text kept)
//   FR-INGEST-01..04 file attachments
//   FR-CHAT-06 tool call indicators (collapsed)

import { derived, get, writable, type Readable, type Writable } from "svelte/store";
import type {
  AgentEvent,
  AllowedPathPersist,
  AssistantMessageEventLike,
  AuthErrorEvent,
  EndpointErrorEvent,
  ChatWorkerAPI,
  PermissionRequest,
  PromptOptions,
  SetupProviderId,
} from "../../shared/api";
import { extractToolInfo } from "../../shared/pi-events";
import { classifyAttachments, type RejectedAttachment } from "./attachment-classifier";
import { isNewTopicDisabled } from "./new-topic-contract";

export interface ToolCallEntry {
  name: string;
  path?: string;
  status: "running" | "done";
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant" | "tool-activity";
  text: string;
  toolCalls?: ToolCallEntry[];
}

/** Pending file attachment chip (FR-INGEST-01/02). */
export interface Attachment {
  path: string;
  name: string;
}

/** A permission question rendered inline in the chat (FR-PERM-07). */
export interface PermissionCard {
  request: PermissionRequest;
  verdict?: "allowed" | "denied";
}

/** Auth failure card shown inline in chat (FR-AUTH-02). */
export interface AuthErrorCard {
  id: number;
  provider: SetupProviderId;
  message: string;
}

/** Unreachable-endpoint card shown inline in chat (FR-PROVIDER-03). */
export interface EndpointErrorCard {
  id: number;
  url: string;
  message: string;
}

export interface ChatController {
  /** Message transcript (user + assistant bubbles). */
  messages: Readable<ChatMessage[]>;
  /** Current input bar value. */
  input: Writable<string>;
  /** Pending file attachments (FR-INGEST). */
  attachments: Writable<Attachment[]>;
  /** Rejected attachment filenames (FR-INGEST-04). */
  attachmentErrors: Readable<string[]>;
  /** Structured rejection reasons for locale-specific messages (FR-INGEST-04). */
  attachmentRejectionReasons: Readable<RejectedAttachment[]>;
  /** True while the agent is generating (agent_start → agent_end). */
  streaming: Readable<boolean>;
  /** Input bar disabled while a response streams (FR-CHAT-02). */
  inputDisabled: Readable<boolean>;
  /** Send allowed with text and/or attachments when not streaming. */
  canSend: Readable<boolean>;
  /** Abort button shown instead of send while streaming. */
  showAbort: Readable<boolean>;
  /** Typing indicator: visible from agent_start until agent_end (FR-CHAT-01). */
  typingIndicator: Readable<boolean>;
  /** Id of the bubble currently receiving streaming deltas. */
  streamingBubbleId: Readable<number | null>;
  /** Permission questions shown inline in the chat (FR-PERM-07). */
  permissions: Readable<PermissionCard[]>;
  /** Auth failure cards shown inline in the chat (FR-AUTH-02). */
  authErrors: Readable<AuthErrorCard[]>;
  /** Unreachable-endpoint cards shown inline in the chat (FR-PROVIDER-03). */
  endpointErrors: Readable<EndpointErrorCard[]>;
  /** Welcome banner visible until the first user message (FR-DEFERRED-01 visual). */
  welcomeVisible: Readable<boolean>;
  /** Whether the deferred banner is open; Close hides it until the next heartbeat delivery (FR-DEFERRED-05). */
  deferredBannerOpen: Readable<boolean>;
  /** True while a topic transition is in flight (FR-TOPIC-02). */
  topicTransitioning: Readable<boolean>;
  /** New topic button disabled while streaming or transitioning (FR-TOPIC-05). */
  newTopicDisabled: Readable<boolean>;
  /** True while a wrap-up closure is in progress (FR-TOPIC-03). */
  wrappingUp: Readable<boolean>;
  /** Done button visible after closure response finishes streaming (FR-TOPIC-03). */
  showClosureDone: Readable<boolean>;

  /** Send current input as a user message (no-op if canSend is false). */
  send(): Promise<void>;
  /** Abort the in-flight generation. Partial text stays in the transcript. */
  abort(): Promise<void>;
  /** Escape key: abort while streaming, no-op when idle (FR-CHAT-03). */
  onEscape(): Promise<void>;
  /** Add files by path (drag/drop or file picker). */
  addAttachments(paths: string[]): void;
  /** Remove a pending attachment before send. */
  removeAttachment(path: string): void;
  /** Clear attachment error toasts. */
  clearAttachmentErrors(): void;
  /** Route a Pi session event into the stores. */
  handleEvent(event: AgentEvent): void;
  /** A tool call is waiting for the user's decision (FR-PERM-07). */
  handlePermissionRequest(request: PermissionRequest): void;
  /** Answer a pending permission card. */
  respondPermission(id: number, allow: boolean, persist?: AllowedPathPersist): Promise<void>;
  /** Remove a resolved permission card from the list (dismiss). */
  dismissPermission(id: number): void;
  /** Hide the welcome banner and acknowledge due deferred items (FR-DEFERRED-01). */
  dismissWelcome(): void;
  /** Hide the welcome/deferred banner without acknowledging items (FR-DEFERRED-04). */
  closeWelcome(): void;
  /** Re-show the deferred banner when mid-session items come due (FR-DEFERRED-03). */
  showDeferredBanner(): void;
  /** Surface a provider auth failure as an inline card (FR-AUTH-02). */
  handleAuthError(event: AuthErrorEvent): void;
  /** Remove an auth error card from the chat. */
  dismissAuthError(id: number): void;
  /** Surface an unreachable custom provider endpoint as an inline card (FR-PROVIDER-03). */
  handleEndpointError(event: EndpointErrorEvent): void;
  /** Remove an endpoint error card from the chat. */
  dismissEndpointError(id: number): void;
  /** Clear the transcript when a topic transition starts (FR-TOPIC-02). */
  clearMessages(): void;
  /** Mark topic transition active and clear the transcript (FR-TOPIC-02). */
  beginTopicTransition(): void;
  /** Mark topic transition complete when the new session is ready. */
  endTopicTransition(): void;
  /** Start now: shutdown current session and boot a fresh one (FR-TOPIC-02). */
  newTopic(): Promise<void>;
  /** Wrap up first: inject closure prompt in current session (FR-TOPIC-03). */
  wrapUp(): Promise<void>;
  /** User finished wrap-up — transition to a fresh session (FR-TOPIC-03). */
  confirmWrapUp(): Promise<void>;
}

export function createChatController(worker: ChatWorkerAPI): ChatController {
  let nextId = 1;

  const messages = writable<ChatMessage[]>([]);
  const input = writable("");
  const attachments = writable<Attachment[]>([]);
  const attachmentErrors = writable<string[]>([]);
  const attachmentRejectionReasons = writable<RejectedAttachment[]>([]);
  const streaming = writable(false);
  const topicTransitioning = writable(false);
  const wrappingUp = writable(false);
  const welcomeVisible = writable(true);
  const deferredBannerOpen = writable(true);

  const inputDisabled = derived(streaming, ($s) => $s);
  const newTopicDisabled = derived([streaming, topicTransitioning], ([$s, $t]) =>
    isNewTopicDisabled($s, $t),
  );
  const showClosureDone = derived([wrappingUp, streaming], ([$w, $s]) => $w && !$s);
  const canSend = derived(
    [input, streaming, attachments],
    ([$input, $s, $attachments]) =>
      ($input.trim().length > 0 || $attachments.length > 0) && !$s,
  );
  const showAbort = derived(streaming, ($s) => $s);
  const typingIndicator = derived(streaming, ($s) => $s);

  // Id of the assistant bubble currently receiving deltas. The bubble is
  // created lazily on the FIRST text_delta so empty responses never produce
  // an empty bubble (FR-CHAT-01).
  const streamingBubbleIdStore = writable<number | null>(null);
  let streamingBubbleId: number | null = null;
  function setStreamingBubbleId(id: number | null) {
    streamingBubbleId = id;
    streamingBubbleIdStore.set(id);
  }

  // Id of the in-flight tool-activity block for the current turn (FR-CHAT-06).
  let streamingToolActivityId: number | null = null;

  function ensureToolActivityBlock(info: { name: string; path?: string }): number {
    if (streamingToolActivityId !== null) {
      messages.update((list) =>
        list.map((m) =>
          m.id === streamingToolActivityId
            ? {
                ...m,
                toolCalls: [
                  ...(m.toolCalls ?? []),
                  { name: info.name, path: info.path, status: "running" as const },
                ],
              }
            : m,
        ),
      );
      return streamingToolActivityId;
    }

    const id = nextId++;
    streamingToolActivityId = id;
    messages.update((list) => [
      ...list,
      {
        id,
        role: "tool-activity" as const,
        text: "",
        toolCalls: [{ name: info.name, path: info.path, status: "running" as const }],
      },
    ]);
    return id;
  }

  function finalizeToolActivityBlock(): void {
    streamingToolActivityId = null;
  }

  function markToolCallDone(event: AgentEvent): void {
    const info = extractToolInfo(event);
    if (!info || streamingToolActivityId === null) return;

    messages.update((list) =>
      list.map((m) => {
        if (m.id !== streamingToolActivityId || !m.toolCalls) return m;
        let matched = false;
        const toolCalls = m.toolCalls.map((entry) => {
          if (!matched && entry.name === info.name && entry.status === "running") {
            matched = true;
            return { ...entry, path: info.path ?? entry.path, status: "done" as const };
          }
          return entry;
        });
        return { ...m, toolCalls };
      }),
    );
  }

  function addAttachments(paths: string[]): void {
    const { accepted, rejected } = classifyAttachments(paths, get(attachments));

    if (accepted.length > 0) {
      attachments.update((list) => [...list, ...accepted]);
    }
    if (rejected.length > 0) {
      attachmentErrors.update((list) => [...list, ...rejected.map((r) => r.name)]);
      attachmentRejectionReasons.update((list) => [...list, ...rejected]);
      clearTimeout(errorDismissTimer);
      errorDismissTimer = setTimeout(clearAttachmentErrors, 4000);
    }
  }

  let errorDismissTimer: ReturnType<typeof setTimeout> | undefined;

  function removeAttachment(path: string): void {
    attachments.update((list) => list.filter((a) => a.path !== path));
  }

  function clearAttachmentErrors(): void {
    clearTimeout(errorDismissTimer);
    attachmentErrors.set([]);
    attachmentRejectionReasons.set([]);
  }

  function dismissWelcome(): void {
    void worker.dismissDeferredItems();
    welcomeVisible.set(false);
    deferredBannerOpen.set(false);
  }

  function closeWelcome(): void {
    welcomeVisible.set(false);
    deferredBannerOpen.set(false);
  }

  function showDeferredBanner(): void {
    deferredBannerOpen.set(true);
  }

  async function send(): Promise<void> {
    if (!get(canSend)) return;
    const text = get(input).trim();
    const pending = get(attachments);
    const attachmentPaths = pending.map((a) => a.path);

    const displayText =
      text ||
      (attachmentPaths.length === 1
        ? `[Attached: ${pending[0].name}]`
        : `[Attached: ${attachmentPaths.length} files]`);

    messages.update((list) => [...list, { id: nextId++, role: "user", text: displayText }]);
    input.set("");
    attachments.set([]);
    welcomeVisible.set(false);

    const options: PromptOptions | undefined = attachmentPaths.length
      ? { attachments: attachmentPaths }
      : undefined;
    await worker.prompt(text, options);
  }

  async function abort(): Promise<void> {
    await worker.abort();
    // The session emits agent_end after aborting; streaming/bubble state is
    // cleared by handleEvent. Partial text already appended stays untouched.
  }

  async function onEscape(): Promise<void> {
    if (!get(streaming)) return; // idle → Escape does nothing
    await abort();
  }

  function appendAssistantText(delta: string): void {
    finalizeToolActivityBlock();

    if (streamingBubbleId === null) {
      const id = nextId++;
      setStreamingBubbleId(id);
      const cleaned = delta.startsWith("thought\n") ? delta.slice("thought\n".length) : delta;
      messages.update((list) => [
        ...list,
        { id, role: "assistant", text: cleaned },
      ]);
      return;
    }
    messages.update((list) =>
      list.map((m) => (m.id === streamingBubbleId ? { ...m, text: m.text + delta } : m)),
    );
  }

  function handleEvent(event: AgentEvent): void {
    switch (event.type) {
      case "agent_start":
        streaming.set(true);
        break;
      case "tool_execution_start": {
        const info = extractToolInfo(event);
        if (info) ensureToolActivityBlock(info);
        break;
      }
      case "tool_execution_end":
        markToolCallDone(event);
        break;
      case "message_update": {
        const sub = event.assistantMessageEvent as AssistantMessageEventLike | undefined;
        if (sub?.type === "text_delta" && typeof sub.delta === "string") {
          appendAssistantText(sub.delta);
        }
        break;
      }
      case "message_end":
        setStreamingBubbleId(null);
        finalizeToolActivityBlock();
        break;
      case "agent_end":
        setStreamingBubbleId(null);
        finalizeToolActivityBlock();
        streaming.set(false);
        messages.update((list) => list.filter((m) => m.role !== "tool-activity"));
        break;
    }
  }

  const permissions = writable<PermissionCard[]>([]);
  const authErrors = writable<AuthErrorCard[]>([]);
  const endpointErrors = writable<EndpointErrorCard[]>([]);

  function handlePermissionRequest(request: PermissionRequest): void {
    permissions.update((cards) => [...cards, { request }]);
  }

  async function respondPermission(
    id: number,
    allow: boolean,
    persist?: AllowedPathPersist,
  ): Promise<void> {
    await worker.resolvePermission(id, allow, persist);
    permissions.update((cards) =>
      cards.map((card) =>
        card.request.id === id ? { ...card, verdict: allow ? "allowed" : "denied" } : card,
      ),
    );
  }

  function dismissPermission(id: number): void {
    permissions.update((cards) => cards.filter((card) => card.request.id !== id));
  }

  function handleAuthError(event: AuthErrorEvent): void {
    authErrors.update((cards) => {
      if (cards.some((c) => c.provider === event.provider)) return cards;
      return [...cards, { id: nextId++, provider: event.provider, message: event.message }];
    });
  }

  function dismissAuthError(id: number): void {
    authErrors.update((cards) => cards.filter((card) => card.id !== id));
  }

  function handleEndpointError(event: EndpointErrorEvent): void {
    endpointErrors.update((cards) => {
      // One card per endpoint: a down endpoint fails every retry, and a stack
      // of identical cards is noise, not information.
      if (cards.some((c) => c.url === event.url)) return cards;
      return [...cards, { id: nextId++, url: event.url, message: event.message }];
    });
  }

  function dismissEndpointError(id: number): void {
    endpointErrors.update((cards) => cards.filter((card) => card.id !== id));
  }

  function clearMessages(): void {
    messages.set([]);
    welcomeVisible.set(true);
  }

  function beginTopicTransition(): void {
    topicTransitioning.set(true);
    wrappingUp.set(false);
    clearMessages();
  }

  function endTopicTransition(): void {
    topicTransitioning.set(false);
  }

  async function newTopic(): Promise<void> {
    if (get(newTopicDisabled)) return;
    topicTransitioning.set(true);
    try {
      await worker.newTopic();
    } catch {
      topicTransitioning.set(false);
    }
  }

  async function wrapUp(): Promise<void> {
    if (get(newTopicDisabled)) return;
    wrappingUp.set(true);
    try {
      await worker.wrapUp();
    } catch {
      wrappingUp.set(false);
    }
  }

  async function confirmWrapUp(): Promise<void> {
    if (!get(wrappingUp)) return;
    wrappingUp.set(false);
    await newTopic();
  }

  return {
    messages,
    input,
    attachments,
    attachmentErrors,
    attachmentRejectionReasons,
    streaming,
    inputDisabled,
    canSend,
    showAbort,
    typingIndicator,
    streamingBubbleId: { subscribe: streamingBubbleIdStore.subscribe } as Readable<number | null>,
    permissions,
    authErrors,
    endpointErrors,
    welcomeVisible,
    deferredBannerOpen,
    topicTransitioning,
    newTopicDisabled,
    wrappingUp,
    showClosureDone,
    send,
    abort,
    onEscape,
    addAttachments,
    removeAttachment,
    clearAttachmentErrors,
    handleEvent,
    handlePermissionRequest,
    respondPermission,
    dismissPermission,
    dismissWelcome,
    closeWelcome,
    showDeferredBanner,
    handleAuthError,
    dismissAuthError,
    handleEndpointError,
    dismissEndpointError,
    clearMessages,
    beginTopicTransition,
    endTopicTransition,
    newTopic,
    wrapUp,
    confirmWrapUp,
  };
}
