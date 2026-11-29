// tests/unit/reflect-fork.test.ts — the reflect fork must strip prefix-bound
// thinking blocks: they are signature-bound to the system prompt and toolset
// they were created with, and the reflect child replays the conversation with
// neither. Gateways without the drop_block binding reject the request; the
// API itself names removing the blocks as valid.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { forkModelApi, writeSanitizedFork } from "../../backends/reflect-fork";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tmp(): string {
  dir ??= mkdtempSync(join(tmpdir(), "buddy-reflect-fork-"));
  return join(dir, "session.jsonl");
}

describe("writeSanitizedFork", () => {
  it("removes thinking and redacted_thinking blocks, keeps everything else verbatim", () => {
    const source = tmp();
    const lines = [
      JSON.stringify({ type: "message", id: "a", message: { role: "assistant", content: [
        { type: "thinking", thinking: "bound", signature: "sig" },
        { type: "text", text: "hello" },
      ] } }),
      JSON.stringify({ type: "message", id: "b", message: { role: "assistant", content: [
        { type: "redacted_thinking", data: "x" },
        { type: "tool_use", id: "t1", name: "read", input: {} },
      ] } }),
      JSON.stringify({ type: "message", id: "c", message: { role: "user", content: [{ type: "text", text: "hi" }] } }),
      JSON.stringify({ type: "compaction", at: "2026-11-29" }), // non-message line passes through
    ];
    writeFileSync(source, lines.join("\n") + "\n");

    const sanitized = writeSanitizedFork(source);
    expect(sanitized).toBe(source.replace(/\.jsonl$/, ".sanitized.jsonl"));

    const out = readFileSync(sanitized, "utf8").split("\n").filter((l) => l.trim() !== "");
    const parsed = out.map((l) => JSON.parse(l));
    expect(parsed[0].message.content).toEqual([{ type: "text", text: "hello" }]);
    expect(parsed[1].message.content).toEqual([{ type: "tool_use", id: "t1", name: "read", input: {} }]);
    expect(parsed[2].message.content).toEqual([{ type: "text", text: "hi" }]);
    expect(parsed[3]).toEqual({ type: "compaction", at: "2026-11-29" });

    // The source file is untouched — the saved fork keeps everything.
    expect(readFileSync(source, "utf8").split("\n").filter((l) => l.trim() !== "")).toHaveLength(4);
  });

  it("leaves messages without thinking blocks identical, no sanitized rewrite needed content-wise", () => {
    const source = tmp();
    const line = JSON.stringify({ type: "message", id: "a", message: { role: "user", content: [{ type: "text", text: "hi" }] } });
    writeFileSync(source, line + "\n");
    const sanitized = writeSanitizedFork(source);
    expect(JSON.parse(readFileSync(sanitized, "utf8"))).toEqual(JSON.parse(line));
  });

  it("returns the original path for an unreadable source", () => {
    const missing = join(tmp(), "nope.jsonl");
    expect(writeSanitizedFork(missing)).toBe(missing);
  });

  it("flattens tool calls and tool results to text when asked", () => {
    const source = tmp();
    const lines = [
      JSON.stringify({ type: "message", id: "a", message: { role: "assistant", content: [
        { type: "toolCall", toolCall: { name: "read", arguments: { path: "/tmp/x" } } },
        { type: "text", text: "done" },
      ] } }),
      JSON.stringify({ type: "message", id: "b", message: { role: "toolResult", content: [{ type: "text", text: "file body" }] } }),
    ];
    writeFileSync(source, lines.join("\n") + "\n");

    const sanitized = writeSanitizedFork(source, { flattenTools: true });
    const parsed = readFileSync(sanitized, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
    expect(parsed[0].message.content[0]).toEqual({ type: "text", text: "[Tool call: read({\"path\":\"/tmp/x\"})]" });
    expect(parsed[0].message.content[1]).toEqual({ type: "text", text: "done" });
    // The tool result becomes a user message carrying the text.
    expect(parsed[1].message.role).toBe("user");
    expect(parsed[1].message.content[0].text).toContain("[Tool result]");
    expect(parsed[1].message.content[0].text).toContain("file body");
  });

  it("leaves tool blocks intact without flattenTools", () => {
    const source = tmp();
    const line = JSON.stringify({ type: "message", id: "b", message: { role: "toolResult", content: [{ type: "text", text: "r" }] } });
    writeFileSync(source, line + "\n");
    const sanitized = writeSanitizedFork(source);
    expect(JSON.parse(readFileSync(sanitized, "utf8")).message.role).toBe("toolResult");
  });

  it("forkModelApi reads the recorded API from the fork's messages", () => {
    const source = tmp();
    writeFileSync(source, JSON.stringify({ type: "message", message: { role: "assistant", api: "openai-completions", content: [] } }) + "\n");
    expect(forkModelApi(source)).toBe("openai-completions");
    expect(forkModelApi(join(tmp(), "missing.jsonl"))).toBeUndefined();
  });
});
