// tests/support/world.ts — Cucumber World for buddy BDD tests.
// Wires: FakeSession (Pi-shaped events) → worker core → chat controller.
// This is the same wiring the real app uses, minus kkrpc transport and DOM.

import { setWorldConstructor, World, type IWorldOptions } from "@cucumber/cucumber";
import { get } from "svelte/store";

import { FakeSession } from "./fake-session";
import { augmentPromptWithAttachments } from "../../backends/session-boot";
import { removeDueDeferredItems } from "../../backends/deferred";
import { createWorkerCore, type WorkerCore } from "../../backends/worker-core";
import { SessionLifecycle } from "../../backends/session-lifecycle";
import type { SpawnReflectOptions } from "../../backends/reflect-spawn";
import type { PromptOptions } from "../../shared/api";
import {
  createChatController,
  type ChatController,
  type ChatMessage,
} from "../../src/lib/chat-controller";
import {
  createScrollController,
  type ScrollController,
} from "../../src/lib/scroll-controller";

/** Simulated scroll viewport (the real one is the ChatView DOM element). */
export interface FakeViewport {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export class BuddyWorld extends World {
  session!: FakeSession;
  core!: WorkerCore;
  controller!: ChatController;
  scroll!: ScrollController;
  viewport: FakeViewport = { scrollTop: 0, scrollHeight: 0, clientHeight: 300 };

  /** DOM focus simulation (focus is a view concern; steps track it here). */
  inputFocused = false;

  /** Simulated textarea element for FR-CHAT-08 height reset. */
  mockTextarea = { style: { height: "auto" }, scrollHeight: 96 };

  /** Permission verdicts the controller sent to the worker (FR-PERM-07). */
  permissionResolutions: Array<{ id: number; allow: boolean }> = [];

  /** Id of the most recent simulated permission request. */
  lastPermissionId?: number;

  /** FR-TOPIC-02: shutdown invoked during a topic transition. */
  topicShutdownCalled = false;
  /** FR-TOPIC-02: fresh session boot after topic transition. */
  topicSessionRestarted = false;
  /** FR-TOPIC-03: closure turn ran before topic transition. */
  closureRan = false;
  /** FR-TOPIC-03: assistant closure text was visible before transition. */
  closureSummaryProduced = false;

  constructor(options: IWorldOptions) {
    super(options);
  }

  /** Optional buddy directory for memory-loop scenarios (FR-GIT-01+). */
  rootDir?: string;
  /** Set by orientation/deferred fixtures that create a temp buddy instance. */
  buddyDir?: string;
  /** FR-DEFERRED-04: how many times the dismiss RPC ran this scenario. */
  deferredDismissRpcCount = 0;
  /** FR-TOPIC-06: text of the wrap-up closure prompt under test. */
  closurePromptText?: string;
  lifecycle?: SessionLifecycle;
  spawnCalls?: SpawnReflectOptions[];

  /** Background: "the app is running" + "the Pi SDK session is connected". */
  connect(
    rootDir?: string,
    options?: {
      force?: boolean;
      trackSpawn?: boolean;
      /** FR-PROVIDER-03: where the active custom provider's endpoint lives. */
      resolveEndpointUrl?: () => string | undefined;
    },
  ): void {
    if (this.controller && !options?.force) return;
    this.rootDir = rootDir ?? this.rootDir ?? this.buddyDir;
    this.deferredDismissRpcCount = 0;
    this.session = new FakeSession();

    // `trackSpawn` decides whether a scenario *inspects* the spawns, never
    // whether they are faked. The double is unconditional: leaving it to a flag
    // meant the production spawn was one forgotten option away (NFR-TEST-02).
    const spawns: SpawnReflectOptions[] = [];
    if (options?.trackSpawn) {
      this.spawnCalls = spawns;
    }

    this.lifecycle = rootDir
      ? new SessionLifecycle({
          rootDir,
          sessionId: "test-session",
          spawnReflect: (spawnOptions) => {
            spawns.push(spawnOptions);
            return 1;
          },
        })
      : undefined;

    // Frontend side: events route straight into the controller, exactly like
    // FrontendAPI.onAgentEvent does in src/utils/agent.ts.
    let controllerRef: ChatController | undefined;
    this.core = createWorkerCore(
      this.session,
      {
        onAgentEvent: (event) => controllerRef?.handleEvent(event),
        onWorkerError: () => {},
        onPermissionRequest: (request) => controllerRef?.handlePermissionRequest(request),
        onOAuthEvent: () => {},
        onShowFile: () => {},
        onDeferredDue: () => {},
        onBudgetAlert: () => {},
    onMaintenancePaused: () => {},
    onOneLiner: () => {},
    onSessionReady: () => {
      controllerRef?.endTopicTransition();
    },
    onTopicTransitionStart: () => {
      controllerRef?.beginTopicTransition();
    },
    onAuthError: (event) => controllerRef?.handleAuthError(event),
    onEndpointError: (event) => controllerRef?.handleEndpointError(event),
      },
      { lifecycle: this.lifecycle, resolveEndpointUrl: options?.resolveEndpointUrl },
    );
    // The session core lacks resolvePermission (it lives in the worker entry
    // point); the world records verdicts like the real RPC would deliver them.
    const self = this;
    this.controller = createChatController({
      ...this.core.api,
      async prompt(text: string, options?: PromptOptions) {
        const sessionAllowedPaths = new Set<string>();
        const augmented = await augmentPromptWithAttachments(text, sessionAllowedPaths, options);
        await self.core.api.prompt(
          augmented.text,
          augmented.images ? { images: augmented.images } : undefined,
        );
      },
      resolvePermission: async (id, allow) => {
        self.permissionResolutions.push({ id, allow });
      },
      dismissDeferredItems: async () => {
        self.deferredDismissRpcCount += 1;
        if (self.rootDir) {
          removeDueDeferredItems(self.rootDir);
        }
      },
      newTopic: async () => {
        self.topicShutdownCalled = true;
        if (self.lifecycle) {
          await self.lifecycle.shutdown();
        } else {
          await self.core.api.shutdown();
        }
        self.core.dispose();
        controllerRef?.beginTopicTransition();
        self.topicSessionRestarted = true;
        self.connect(undefined, { force: true });
      },
      wrapUp: async () => {
        self.closureRan = true;
        self.session.streamResponse([
          "Summary: we discussed the previous topic. Next action: continue tomorrow.",
        ]);
        const messages = controllerRef ? get(controllerRef.messages) : [];
        self.closureSummaryProduced = messages.some(
          (m) => m.role === "assistant" && m.text.includes("Summary"),
        );
      },
    });
    controllerRef = this.controller;

    // Scroll controller wired to the simulated viewport, mirroring ChatView:
    // content growth → notifyContentGrown(); scrollToLatest jumps to bottom.
    this.scroll = createScrollController(() => {
      this.viewport.scrollTop = Math.max(
        0,
        this.viewport.scrollHeight - this.viewport.clientHeight,
      );
    });

    // Content size tracks the transcript, like the DOM does. Each message
    // contributes height proportional to its text length.
    this.controller.messages.subscribe((list: ChatMessage[]) => {
      this.viewport.scrollHeight = list.reduce(
        (h, m) => h + 40 + Math.ceil(m.text.length / 60) * 20,
        0,
      );
      this.scroll.notifyContentGrown();
    });

    // The app focuses the input bar as soon as the chat view mounts.
    this.inputFocused = true;
  }

  /** Read a store value synchronously. */
  read<T>(store: { subscribe: (run: (value: T) => void) => () => void }): T {
    return get(store as never) as T;
  }
}

setWorldConstructor(BuddyWorld);
