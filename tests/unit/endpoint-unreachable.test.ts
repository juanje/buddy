// tests/unit/endpoint-unreachable.test.ts — FR-PROVIDER-03.
//
// Every failure the FR names is checked against the real thing where it can
// be: a refused connection is a real fetch to a port with nothing listening,
// a timeout is a real server that accepts and never answers. The DNS case
// injects a fetch double with Node's real ENOTFOUND error shape, because a
// hostname that truly does not resolve depends on the machine's resolver.

import { describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { get } from "svelte/store";

import { probeEndpoint } from "../../backends/endpoint-probe";
import {
  importCustomProvidersFile,
  registeredProviderBaseUrl,
} from "../../backends/custom-providers";
import { isEndpointUnreachableMessage } from "../../backends/endpoint-errors";
import { createWorkerCore } from "../../backends/worker-core";
import { FakeSession } from "../support/fake-session";
import { createChatController } from "../../src/lib/chat-controller";
import type { FrontendAPI } from "../../shared/api";

/** A port number with nothing listening on it. */
async function unusedPort(): Promise<number> {
  const probe = http.createServer(() => {});
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

interface Recorded {
  url: string;
  headers: http.IncomingHttpHeaders;
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; port: number; requests: Recorded[] }> {
  const requests: Recorded[] = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? "", headers: req.headers });
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port, requests };
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "buddy-endpoint-unreachable-"));
}

const MODELS_JSON = (baseUrl: string, api = "openai-completions") =>
  JSON.stringify({
    providers: {
      gateway: {
        name: "Gateway",
        baseUrl,
        api,
        models: [{ id: "test-model", contextWindow: 32768, maxTokens: 1024 }],
      },
    },
  });

const publicDns = async () => ["93.184.216.34"];

describe("probeEndpoint (FR-PROVIDER-03)", () => {
  it("names the endpoint and the refused connection — not 'fetch failed'", async () => {
    const port = await unusedPort();
    const url = `http://127.0.0.1:${port}/v1`;

    const result = await probeEndpoint(url, "openai-completions", "tok");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain(url);
      expect(result.error).toMatch(/connection was refused/i);
      expect(result.error).toMatch(/could not reach/i);
    }
  });

  it("names a DNS failure distinctly", async () => {
    const url = "http://buddy-unreachable.invalid/v1";
    const fetchFn = (async () => {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("getaddrinfo ENOTFOUND buddy-unreachable.invalid"), {
          code: "ENOTFOUND",
        }),
      });
    }) as typeof fetch;

    const result = await probeEndpoint(url, "openai-completions", "tok", { fetchFn });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain(url);
      expect(result.error).toMatch(/could not resolve/i);
    }
  });

  it("times out a stalled endpoint visibly instead of hanging", async () => {
    const { server, port } = await startServer(() => {});
    try {
      const url = `http://127.0.0.1:${port}/v1`;
      const started = Date.now();

      const result = await probeEndpoint(url, "openai-completions", "tok", { timeoutMs: 150 });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain(url);
        expect(result.error).toMatch(/did not respond/i);
      }
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  });

  it("distinguishes a rejected token from an unreachable endpoint", async () => {
    const { server, port } = await startServer((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end("{}");
    });
    try {
      const url = `http://127.0.0.1:${port}/v1`;

      const result = await probeEndpoint(url, "openai-completions", "tok");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/rejected the token/i);
        expect(result.error).not.toMatch(/could not reach|could not resolve|did not respond|refused/i);
      }
    } finally {
      server.close();
    }
  });

  it("probes an anthropic-messages gateway with its own auth shape", async () => {
    const { server, port, requests } = await startServer((req, res) => {
      if (req.headers["x-api-key"] === "tok") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      } else {
        res.writeHead(401, { "content-type": "application/json" });
        res.end("{}");
      }
    });
    try {
      const url = `http://127.0.0.1:${port}/v1`;

      // The endpoint answers 401 to anything OpenAI-shaped, so this only
      // passes if the probe sent the anthropic-style header and path.
      const result = await probeEndpoint(url, "anthropic-messages", "tok");

      expect(result.ok).toBe(true);
      expect(requests.some((r) => r.url.endsWith("/v1/models"))).toBe(true);
      expect(requests.every((r) => r.headers.authorization === undefined)).toBe(true);
    } finally {
      server.close();
    }
  });

  it("probes an openai-compatible endpoint with a Bearer header", async () => {
    const { server, port, requests } = await startServer((req, res) => {
      if (req.headers.authorization === "Bearer tok") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      } else {
        res.writeHead(401, { "content-type": "application/json" });
        res.end("{}");
      }
    });
    try {
      const result = await probeEndpoint(
        `http://127.0.0.1:${port}/v1`,
        "openai-completions",
        "tok",
      );

      expect(result.ok).toBe(true);
      expect(requests.every((r) => r.headers["x-api-key"] === undefined)).toBe(true);
    } finally {
      server.close();
    }
  });
});

describe("import with an unreachable endpoint (FR-PROVIDER-03)", () => {
  it("fails before writing anything, with a message naming the endpoint", async () => {
    const dir = tempDir();
    try {
      const port = await unusedPort();
      const url = `http://127.0.0.1:${port}/v1`;
      const modelsPath = join(dir, "models.json");
      const authPath = join(dir, "auth.json");

      const result = await importCustomProvidersFile(MODELS_JSON(url), {
        token: "gateway-token",
        modelsPath,
        authPath,
        lookupFn: publicDns,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain(url);
        expect(result.error).toMatch(/connection was refused/i);
      }
      expect(existsSync(modelsPath)).toBe(false);
      expect(existsSync(authPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still imports a keyless provider without touching the network", async () => {
    // A local server may legitimately be registered before it is ever
    // started; only key validation probes the endpoint.
    const dir = tempDir();
    try {
      const modelsPath = join(dir, "models.json");
      const result = await importCustomProvidersFile(
        MODELS_JSON("http://127.0.0.1:1/v1"),
        { modelsPath, authPath: join(dir, "auth.json"), lookupFn: publicDns },
      );

      expect(result.ok).toBe(true);
      expect(JSON.parse(readFileSync(modelsPath, "utf8")).providers.gateway).toBeTruthy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("registeredProviderBaseUrl (FR-PROVIDER-03)", () => {
  it("resolves the endpoint URL of a registered custom provider", () => {
    const dir = tempDir();
    try {
      const modelsPath = join(dir, "models.json");
      writeFileSync(modelsPath, MODELS_JSON("http://127.0.0.1:11434/v1"));

      expect(registeredProviderBaseUrl("gateway", modelsPath)).toBe("http://127.0.0.1:11434/v1");
      expect(registeredProviderBaseUrl("not-registered", modelsPath)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("isEndpointUnreachableMessage (FR-PROVIDER-03)", () => {
  it("recognizes the SDK's network failure texts", () => {
    expect(isEndpointUnreachableMessage("fetch failed")).toBe(true);
    expect(isEndpointUnreachableMessage("connect ECONNREFUSED 127.0.0.1:11434")).toBe(true);
    expect(isEndpointUnreachableMessage("getaddrinfo ENOTFOUND api.example.com")).toBe(true);
    expect(isEndpointUnreachableMessage("Request timed out")).toBe(true);
  });

  it("does not swallow auth failures", () => {
    expect(isEndpointUnreachableMessage("OAuth refresh failed for anthropic")).toBe(false);
    expect(isEndpointUnreachableMessage("401 unauthorized: invalid API key")).toBe(false);
  });
});

function frontendMock() {
  const onEndpointError = vi.fn();
  const onAuthError = vi.fn();
  const frontend = {
    onAgentEvent: () => {},
    onWorkerError: () => {},
    onPermissionRequest: () => {},
    onOAuthEvent: () => {},
    onShowFile: () => {},
    onDeferredDue: () => {},
    onBudgetAlert: () => {},
    onMaintenancePaused: () => {},
    onOneLiner: () => {},
    onSessionReady: () => {},
    onTopicTransitionStart: () => {},
    onAuthError,
    onEndpointError,
  } as unknown as FrontendAPI;
  return { frontend, onEndpointError, onAuthError };
}

describe("worker core endpoint errors (FR-PROVIDER-03)", () => {
  it("forwards a mid-session network failure as an endpoint error with the URL", () => {
    const session = new FakeSession();
    const { frontend, onEndpointError } = frontendMock();
    createWorkerCore(session, frontend, {
      resolveEndpointUrl: () => "http://127.0.0.1:11434/v1",
    });

    session.emitAuthError("fetch failed");
    session.endStreaming();

    expect(onEndpointError).toHaveBeenCalledOnce();
    const event = onEndpointError.mock.calls[0][0] as { url: string; message: string };
    expect(event.url).toBe("http://127.0.0.1:11434/v1");
    expect(event.message).toBe("fetch failed");
  });

  it("does not turn an auth failure into an endpoint error", () => {
    const session = new FakeSession();
    const { frontend, onEndpointError, onAuthError } = frontendMock();
    createWorkerCore(session, frontend, {
      resolveEndpointUrl: () => "http://127.0.0.1:11434/v1",
    });

    session.emitAuthError("OAuth refresh failed for anthropic");

    expect(onEndpointError).not.toHaveBeenCalled();
    expect(onAuthError).toHaveBeenCalledOnce();
  });

  it("stays silent when the active provider has no custom endpoint", () => {
    const session = new FakeSession();
    const { frontend, onEndpointError } = frontendMock();
    createWorkerCore(session, frontend, { resolveEndpointUrl: () => undefined });

    session.emitAuthError("fetch failed");

    expect(onEndpointError).not.toHaveBeenCalled();
  });
});

describe("chat controller endpoint errors (FR-PROVIDER-03)", () => {
  function fakeWorker() {
    return {
      prompt: async () => {},
      abort: async () => {},
      resolvePermission: async () => {},
      dismissDeferredItems: async () => {},
      shutdown: async () => {},
      newTopic: async () => {},
      wrapUp: async () => {},
    };
  }

  it("shows a recoverable card naming the URL and dismisses it", () => {
    const controller = createChatController(fakeWorker());

    controller.handleEndpointError({ url: "http://127.0.0.1:11434/v1", message: "fetch failed" });
    const cards = get(controller.endpointErrors);
    expect(cards.length).toBe(1);
    expect(cards[0].url).toBe("http://127.0.0.1:11434/v1");
    expect(cards[0].message).toBe("fetch failed");

    controller.dismissEndpointError(cards[0].id);
    expect(get(controller.endpointErrors).length).toBe(0);
  });

  it("does not duplicate the card while the endpoint is still down", () => {
    const controller = createChatController(fakeWorker());

    controller.handleEndpointError({ url: "http://127.0.0.1:11434/v1", message: "fetch failed" });
    controller.handleEndpointError({ url: "http://127.0.0.1:11434/v1", message: "fetch failed" });

    expect(get(controller.endpointErrors).length).toBe(1);
  });
});
