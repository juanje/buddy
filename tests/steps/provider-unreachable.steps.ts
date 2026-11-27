// tests/steps/provider-unreachable.steps.ts — FR-PROVIDER-03 legible
// unreachable-endpoint failures.
//
// The import scenarios run the real backend against real local endpoints: a
// port with nothing listening (refused), a server that accepts and never
// answers (timeout, via an injected short probe timeout), and one that only
// accepts anthropic-style auth (the probe must use the provider's own api
// shape from models.json). The DNS case injects a fetch double with Node's
// real ENOTFOUND error shape, because a hostname that truly does not resolve
// depends on the test machine's resolver. The mid-session scenario drives the
// same wiring the app uses: FakeSession → worker core → chat controller.

import { After, Given, Then, When } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { get } from "svelte/store";
import type { Readable } from "svelte/store";

import { t } from "../../src/lib/i18n";
import type { CustomProviderImportResult } from "../../shared/api";
import type { BuddyWorld } from "../support/world";

/** A probe request as recorded by the scenario's endpoint. */
interface RecordedRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
}

interface EndpointErrorCardLike {
  id: number;
  url: string;
  message: string;
}

interface UnreachableWorld extends BuddyWorld {
  // Shared with custom-provider.steps' ProviderWorld (same runtime World
  // instance): the "a temp buddy config directory" Given sets these.
  configDir?: string;
  modelsPath?: string;
  authPath?: string;
  sourcePath?: string;
  importToken?: string;
  /** The scenario's own endpoint (distinct from custom-provider.steps'). */
  unreachableServer?: http.Server;
  /** Port the scenario's endpoint (running or not) lives at. */
  scenarioPort?: number;
  unreachableRequests?: RecordedRequest[];
  importLookupFn?: () => Promise<string[]>;
  importFetch?: typeof fetch;
  probeTimeoutMs?: number;
  lastImport?: CustomProviderImportResult;
  /** The URL the mid-session scenario's provider lives at. */
  activeEndpointUrl?: string;
}

/** A port number with nothing listening on it. */
async function unusedPort(): Promise<number> {
  const probe = http.createServer(() => {});
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function startServer(
  world: UnreachableWorld,
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<number> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? "", headers: req.headers });
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  world.unreachableServer = server;
  world.unreachableRequests = requests;
  return (server.address() as AddressInfo).port;
}

function writeModelsJson(
  world: UnreachableWorld,
  id: string,
  baseUrl: string,
  api: string = "openai-completions",
): void {
  writeFileSync(
    world.sourcePath!,
    JSON.stringify({
      providers: {
        [id]: {
          name: "Gateway",
          baseUrl,
          api,
          models: [{ id: "test-model", contextWindow: 32768, maxTokens: 1024 }],
        },
      },
    }),
  );
}

/** The import every When shares: real backend, temp paths, injected probe knobs. */
async function runImport(world: UnreachableWorld): Promise<void> {
  const raw = readFileSync(world.sourcePath!, "utf8");
  const mod = await import("../../backends/custom-providers");
  world.lastImport = await mod.importCustomProvidersFile(raw, {
    token: world.importToken,
    modelsPath: world.modelsPath!,
    authPath: world.authPath!,
    lookupFn: world.importLookupFn,
    endpointFetch: world.importFetch,
    probeTimeoutMs: world.probeTimeoutMs,
  });
}

After(function (this: UnreachableWorld) {
  if (this.unreachableServer) {
    this.unreachableServer.closeAllConnections?.();
    this.unreachableServer.close();
    this.unreachableServer = undefined;
  }
});

Given("a local model endpoint that is not running", async function (this: UnreachableWorld) {
  await unusedPort(); // nothing listens here — connections are refused
});

Given("a local model endpoint that never responds", async function (this: UnreachableWorld) {
  // Accepts the connection, then says nothing: the probe must time out, not
  // hang. A short injected timeout keeps the scenario fast.
  const port = await startServer(this, () => {});
  this.probeTimeoutMs = 200;
  this.scenarioPort = port;
});

Given("a local model endpoint that rejects the API key with HTTP {int}", async function (
  this: UnreachableWorld,
  status: number,
) {
  const port = await startServer(this, (_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end("{}");
  });
  this.scenarioPort = port;
});

Given("a local model endpoint that only accepts anthropic-style auth", async function (
  this: UnreachableWorld,
) {
  // A gateway probed OpenAI-style (Authorization: Bearer) answers 401 here;
  // only the anthropic-style x-api-key header is accepted. If the probe does
  // not use the provider's own api shape, this scenario fails.
  const port = await startServer(this, (req, res) => {
    if (req.headers["x-api-key"] === "gateway-token") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    } else {
      res.writeHead(401, { "content-type": "application/json" });
      res.end("{}");
    }
  });
  this.scenarioPort = port;
});

Given("a models.json file defining provider {string} pointing at that endpoint", function (
  this: UnreachableWorld,
  id: string,
) {
  writeModelsJson(this, id, `http://127.0.0.1:${this.scenarioPort}/v1`);
});

Given(
  "a models.json file defining provider {string} with api {string} pointing at that endpoint",
  function (this: UnreachableWorld, id: string, api: string) {
    writeModelsJson(this, id, `http://127.0.0.1:${this.scenarioPort}/v1`, api);
  },
);

Given("a models.json file defining provider {string} at a hostname that does not resolve", function (
  this: UnreachableWorld,
  id: string,
) {
  writeModelsJson(this, id, "http://buddy-unreachable.invalid/v1");
  // NFR-SEC-18 validation passes (the resolver claims an ordinary public
  // address), but the probe's fetch fails with Node's real ENOTFOUND shape.
  this.importLookupFn = async () => ["93.184.216.34"];
  this.importFetch = (async () => {
    throw Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("getaddrinfo ENOTFOUND buddy-unreachable.invalid"), {
        code: "ENOTFOUND",
      }),
    });
  }) as typeof fetch;
});

Given("the chat is connected with custom provider {string} at url {string}", async function (
  this: UnreachableWorld,
  id: string,
  url: string,
) {
  // Register the provider for real (keyless: no probe, no running server
  // needed), then connect the chat with the production resolver — the same
  // function the worker uses to find the active provider's endpoint.
  writeModelsJson(this, id, url);
  const raw = readFileSync(this.sourcePath!, "utf8");
  const mod = await import("../../backends/custom-providers");
  const registered = await mod.importCustomProvidersFile(raw, {
    modelsPath: this.modelsPath,
    authPath: this.authPath,
  });
  assert.ok(registered.ok, `provider registration failed: ${registered.ok ? "" : registered.error}`);
  const modelsPath = this.modelsPath!;
  this.activeEndpointUrl = url;
  this.connect(undefined, {
    resolveEndpointUrl: () => mod.registeredProviderBaseUrl(id, modelsPath),
  });
});

When("the user registers the provider by importing the models.json file", async function (
  this: UnreachableWorld,
) {
  await runImport(this);
});

When("the endpoint goes down and the provider fails with {string}", async function (
  this: UnreachableWorld,
  message: string,
) {
  this.controller.input.set("hello");
  await this.controller.send();
  // The SDK surfaces a dead endpoint as a message_end with stopReason
  // "error" — the same event shape FakeSession.emitAuthError produces.
  this.session.emitAuthError(message);
  this.session.endStreaming();
});

Then("the import fails with an error naming the endpoint", function (this: UnreachableWorld) {
  assert.ok(this.lastImport, "no import ran");
  assert.ok(this.lastImport.ok === false, "import unexpectedly succeeded");
  const error = this.lastImport.ok ? "" : this.lastImport.error;
  assert.ok(
    this.scenarioPort !== undefined || this.activeEndpointUrl !== undefined,
    "scenario set no endpoint",
  );
  const baseUrl =
    this.activeEndpointUrl ?? `http://127.0.0.1:${this.scenarioPort}/v1`;
  assert.match(
    error,
    new RegExp(baseUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    `error does not name the endpoint: ${error}`,
  );
});

Then("the error says the connection was refused", function (this: UnreachableWorld) {
  const error = this.lastImport!.ok ? "" : this.lastImport!.error;
  assert.match(error, /could not reach/i);
  assert.match(error, /connection was refused/i);
});

Then("the error says the address could not be resolved", function (this: UnreachableWorld) {
  const error = this.lastImport!.ok ? "" : this.lastImport!.error;
  assert.match(error, /could not resolve/i);
});

Then("the error says the endpoint did not respond", function (this: UnreachableWorld) {
  const error = this.lastImport!.ok ? "" : this.lastImport!.error;
  assert.match(error, /did not respond/i);
});

Then("the import fails with an error saying the token was rejected", function (
  this: UnreachableWorld,
) {
  assert.ok(this.lastImport && this.lastImport.ok === false, "import unexpectedly succeeded");
  const error = this.lastImport!.ok ? "" : this.lastImport!.error;
  assert.match(error, /rejected the token/i);
});

Then("the error is not an API key rejection", function (this: UnreachableWorld) {
  const error = this.lastImport!.ok ? "" : this.lastImport!.error;
  assert.doesNotMatch(error, /rejected the token|unauthorized|HTTP 40[13]/i);
});

Then("the error does not say the endpoint could not be reached", function (
  this: UnreachableWorld,
) {
  const error = this.lastImport!.ok ? "" : this.lastImport!.error;
  assert.doesNotMatch(error, /could not reach|could not resolve|did not respond|refused/i);
});

Then("the probe reached the endpoint with an anthropic-style auth header", function (
  this: UnreachableWorld,
) {
  const requests = this.unreachableRequests ?? [];
  assert.ok(
    requests.some(
      (r) => r.url.endsWith("/v1/models") && r.headers["x-api-key"] === "gateway-token",
    ),
    `no anthropic-style probe request reached the endpoint; saw: ${JSON.stringify(
      requests.map((r) => ({ url: r.url, auth: r.headers.authorization, key: r.headers["x-api-key"] })),
    )}`,
  );
  assert.ok(
    requests.every((r) => r.headers.authorization === undefined),
    "the probe sent an OpenAI-style Authorization header to an anthropic-messages gateway",
  );
});

function endpointErrorCards(
  world: UnreachableWorld,
): Readable<EndpointErrorCardLike[]> {
  const store = (world.controller as unknown as { endpointErrors?: Readable<EndpointErrorCardLike[]> })
    .endpointErrors;
  assert.ok(store, "the chat controller has no endpoint error store");
  return store;
}

Then("the chat shows a recoverable error naming the endpoint URL", function (
  this: UnreachableWorld,
) {
  const cards = get(endpointErrorCards(this));
  assert.ok(cards.length >= 1, "expected an endpoint error card");
  assert.equal(cards[0].url, this.activeEndpointUrl);
});

Then("the error guides the user to check the server at that URL", function (
  this: UnreachableWorld,
) {
  const cards = get(endpointErrorCards(this));
  assert.ok(cards.length >= 1, "expected an endpoint error card");
  const strings = get(t);
  const template = (strings as unknown as { endpointErrorCardBody?: string }).endpointErrorCardBody;
  assert.ok(template, "no localized endpoint error body");
  const body = template.replace("{url}", this.activeEndpointUrl!);
  assert.match(body, new RegExp(`running at ${this.activeEndpointUrl}`, "i"));
});

Then("dismissing the error keeps the chat usable", function (this: UnreachableWorld) {
  const cards = get(endpointErrorCards(this));
  assert.ok(cards.length >= 1, "expected an endpoint error card");
  const dismiss = (this.controller as unknown as { dismissEndpointError?: (id: number) => void })
    .dismissEndpointError;
  assert.ok(dismiss, "the chat controller cannot dismiss an endpoint error");
  dismiss.call(this.controller, cards[0].id);
  assert.deepEqual(get(endpointErrorCards(this)), []);
  // Recoverable, not fatal: streaming ended and the user can send again.
  assert.equal(get(this.controller.streaming), false);
  this.controller.input.set("try again");
  assert.equal(get(this.controller.canSend), true);
});
