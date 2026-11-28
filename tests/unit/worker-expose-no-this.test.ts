// tests/unit/worker-expose-no-this.test.ts — kkrpc's handler receiver is not
// contractual: it differs between transports (a direct stdio channel binds
// the expose object; the webview→Rust→stdio path does not). A handler
// calling a sibling through `this` worked in every test harness and failed
// live with "this.getAuthStatus is not a function", leaving Settings empty
// with no visible error. Handlers must not depend on `this`.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(join(__dirname, "../../backends/agent-worker.ts"), "utf8");

function exposeBlock(src: string): string {
  const start = src.indexOf("expose: {");
  expect(start, "expose object not found in agent-worker.ts").toBeGreaterThan(0);
  // The expose object ends at the channel construction's closing "});" at
  // two-space indentation.
  const end = src.indexOf("\n  });", start);
  expect(end, "expose object end not found in agent-worker.ts").toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("worker expose handlers", () => {
  it("never use `this` — the kkrpc receiver is not contractual across transports", () => {
    expect(exposeBlock(source)).not.toMatch(/\bthis\./);
  });
});
