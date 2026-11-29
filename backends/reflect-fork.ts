// backends/reflect-fork.ts — sanitize a session fork for the reflect child.
//
// The reflect child replays the forked conversation with a different context
// than the live session had: no system prompt and no tools. Two kinds of
// history block cannot survive that replay:
//
// 1. Thinking blocks are signature-bound to the prefix they were created with
//    (system prompt + toolset), so replaying them under a different prefix is
//    rejected ("Invalid `signature` in `thinking` block…"). Providers that
//    support the drop_block binding handle it natively; a gateway often
//    implements only a subset of those betas and rejects the request. The API
//    itself names removing the blocks as valid, and the reflect summary never
//    needed the model's own reasoning. Stripped for every provider.
//
// 2. Tool calls in the history with no tools in the request. OpenAI-completions
//    gateways that render a chat template (vLLM/LiteLLM-hosted models, verified
//    live on an enmaas-hosted GLM: "render rejected the request") can fail the
//    template render for that combination. Flattening tool calls and results to
//    plain text lets any provider replay the conversation; the reflect is a
//    summarization pass, and text carries everything a summary needs. Applied
//    only when the model running the reflect speaks openai-completions —
//    anthropic-messages gateways replay tool blocks natively and keep the
//    richer history.
//
// Both act on a copy: the live session and the saved fork keep everything.

import { readFileSync, writeFileSync } from "node:fs";

/** Content block types that are signature-bound to the prefix they were created in. */
const PREFIX_BOUND_BLOCKS = new Set(["thinking", "redacted_thinking"]);

/** Cap for a flattened tool result: the reflect is a summary, not a continuation. */
const FLATTENED_TOOL_RESULT_MAX_CHARS = 4000;

interface ForkLine {
  type?: string;
  message?: {
    role?: string;
    api?: string;
    content?: unknown;
  };
}

export interface SanitizeForkOptions {
  /**
   * Flatten toolCall blocks and toolResult messages to plain text. Pass when
   * the model running the reflect speaks openai-completions through a
   * template-rendering gateway.
   */
  flattenTools?: boolean;
}

/**
 * Write a copy of the session JSONL at `sourcePath` sanitized for the reflect,
 * and return its path (`<name>.sanitized.jsonl`, beside the source, so the
 * fork dir's retention pruning governs it too).
 *
 * Line-perfect otherwise: non-message lines and messages without array content
 * pass through untouched, so the session's structure survives verbatim. An
 * unreadable source returns the original path unchanged and the fork fails on
 * it as it would have anyway.
 */
export function writeSanitizedFork(sourcePath: string, options: SanitizeForkOptions = {}): string {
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
    const message = parsed?.message;
    if (parsed?.type === "message" && message && Array.isArray(message.content)) {
      let changed = false;
      let content = message.content as Array<Record<string, unknown>>;

      const withoutPrefixBound = content.filter((block) => {
        const bound = typeof block === "object" && block !== null && PREFIX_BOUND_BLOCKS.has(String(block.type ?? ""));
        if (bound) changed = true;
        return !bound;
      });
      content = withoutPrefixBound;

      if (options.flattenTools) {
        content = content.map((block) =>
          block.type === "toolCall" ? toolCallAsText(block) : block,
        );
        if (message.role === "toolResult") {
          message.role = "user";
          content = [toolResultAsText(content)];
        }
        changed = true;
      }

      if (changed) {
        message.content = content;
        out.push(JSON.stringify(parsed));
        continue;
      }
    }
    out.push(line);
  }
  writeFileSync(targetPath, out.join("\n") + "\n");
  return targetPath;
}

/** The API the forked session ran on, from its recorded assistant messages. */
export function forkModelApi(sourcePath: string): string | undefined {
  let raw: string;
  try {
    raw = readFileSync(sourcePath, "utf8");
  } catch {
    return undefined;
  }
  let api: string | undefined;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as ForkLine;
      if (parsed?.type === "message" && parsed.message?.api) {
        api = parsed.message.api;
      }
    } catch {
      // Not JSON — not a message line.
    }
  }
  return api;
}

function toolCallAsText(block: Record<string, unknown>): Record<string, unknown> {
  const call = (block.toolCall ?? block) as { name?: string; arguments?: unknown; input?: unknown };
  const name = call.name ?? "unknown-tool";
  const args = JSON.stringify(call.arguments ?? call.input ?? {}).slice(0, 200);
  return { type: "text", text: `[Tool call: ${name}(${args})]` };
}

function toolResultAsText(content: Array<Record<string, unknown>>): Record<string, unknown> {
  const text = content
    .map((block) => (typeof block.text === "string" ? block.text : ""))
    .join("\n")
    .slice(0, FLATTENED_TOOL_RESULT_MAX_CHARS);
  return { type: "text", text: `[Tool result] ${text}` };
}
