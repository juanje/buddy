// backends/reflect-fork.ts — sanitize a session fork for the reflect child.
//
// The reflect child replays the forked conversation with a different context
// than the live session had: no system prompt and no tools. A thinking block
// in the history is signature-bound to the prefix it was created with, so
// replaying it under a different system prompt or toolset is rejected by the
// API ("Invalid `signature` in `thinking` block… The `system` prompt and the
// `tools` list both differ from when this block was created"). Providers that
// support the drop_block binding handle this natively; an OpenAI- or
// Anthropic-compatible gateway often implements only a subset of those betas
// and rejects the request outright.
//
// Removing the thinking blocks is the portable fix — the API itself names it
// as a valid option, and the reflect summary never needed the model's own
// reasoning, only the conversation. Applied to a copy: the live session and
// the saved fork keep everything.

import { readFileSync, writeFileSync } from "node:fs";

/** Content block types that are signature-bound to the prefix they were created in. */
const PREFIX_BOUND_BLOCKS = new Set(["thinking", "redacted_thinking"]);

interface ForkLine {
  type?: string;
  message?: { content?: unknown };
}

/**
 * Write a copy of the session JSONL at `sourcePath` with prefix-bound thinking
 * blocks removed from every message, and return its path (`<name>.sanitized.jsonl`,
 * beside the source, so the fork dir's retention pruning governs it too).
 *
 * Line-perfect otherwise: non-message lines and messages without array content
 * pass through untouched, so the session's structure survives verbatim. An
 * unreadable source returns the original path unchanged and the fork fails on
 * it as it would have anyway.
 */
export function writeSanitizedFork(sourcePath: string): string {
  const targetPath = sourcePath.replace(/\.jsonl$/, ".sanitized.jsonl");
  let raw: string;
  try {
    raw = readFileSync(sourcePath, "utf8");
  } catch {
    return sourcePath;
  }
  const out: string[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    let parsed: ForkLine | undefined;
    try {
      parsed = JSON.parse(line) as ForkLine;
    } catch {
      out.push(line);
      continue;
    }
    const content = parsed?.message?.content;
    if (parsed?.type === "message" && Array.isArray(content)) {
      const kept = content.filter(
        (block) =>
          !(
            typeof block === "object" &&
            block !== null &&
            PREFIX_BOUND_BLOCKS.has((block as { type?: string }).type ?? "")
          ),
      );
      if (kept.length !== content.length) {
        parsed.message!.content = kept;
        out.push(JSON.stringify(parsed));
        continue;
      }
    }
    out.push(line);
  }
  writeFileSync(targetPath, out.join("\n") + "\n");
  return targetPath;
}
