// scripts/retry-reflect.ts — Retry a failed session-end reflect from its saved fork.
//
// Usage:
//   npx tsx scripts/retry-reflect.ts <rootDir> [forked-session-file] [--fresh]
//
// If forked-session-file is omitted, uses the most recent .jsonl in
// <rootDir>/.buddy/reflect-sessions/.
//
// --fresh: use the configured provider's fast-tier model instead of inheriting
//   from the fork. Same model reflect-child uses in production. Useful when the
//   fork's provider has no credits or the fork is multi-provider.
//
// This replays the same codepath as reflect-child.ts runReflect() for
// session-end mode, using the real brain directory and auth credentials.

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

import {
  createAgentSession,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

import { GIT_COMMIT_PREFIX, REFLECT_SESSIONS_DIR } from "../shared/defaults";
import { resolveFastTierModel } from "../backends/fast-model";
import { logEvent } from "../backends/app-logger";
import { commitAll } from "../backends/git";
import { acquireLock, releaseLock } from "../backends/maintenance";
import { alignHttpDispatcherWithPi } from "../backends/pi-http-dispatcher";
import { collectAssistantText } from "../backends/pi-utils";
import { createBuddyModelRuntime } from "../backends/provider-auth";
import { buddyAgentDir } from "../backends/global-config";
import { createBuddyResourceLoader } from "../backends/resource-loader";
import { buildReflectUserPrompt, extractObservationsSection } from "../backends/reflect-prompts";
import {
  appendReflectObservations,
  finalizeReflectToDailyLog,
  sanitizeReflectOutput,
  updateLogsIndexEntry,
} from "../backends/reflect";
import { recordSessionUsage } from "../backends/usage-tracker";
import { globalConfigDir } from "../backends/global-config";
import { clearSessionPersistence } from "../backends/crash-recovery";
import { toIsoDay } from "../shared/dates";
import type { AgentEvent } from "../shared/api";

function findLatestFork(rootDir: string): string | undefined {
  const dir = join(rootDir, REFLECT_SESSIONS_DIR);
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => ({ name: f, mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return files.length > 0 ? join(dir, files[0].name) : undefined;
}

function extractSessionDate(forkFile: string): string {
  const name = basename(forkFile);
  const match = name.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : toIsoDay(new Date());
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const fresh = rawArgs.includes("--fresh") || rawArgs.includes("--force-model");
  const args = rawArgs.filter((a) => a !== "--fresh" && a !== "--force-model");

  if (args.length === 0 || args[0] === "--help") {
    console.log(`Usage: npx tsx scripts/retry-reflect.ts <rootDir> [forked-session-file] [--fresh]

Re-runs the session-end reflect using the saved fork file.
If no fork file is specified, uses the most recent one.

Options:
  --fresh         Use configured provider's fast-tier model (same as production reflect)
  --force-model   Alias for --fresh (deprecated)`);
    process.exit(0);
  }

  const rootDir = args[0];
  if (!existsSync(rootDir)) {
    console.error(`Root dir not found: ${rootDir}`);
    process.exit(1);
  }

  const forkedSessionFile = args[1] ?? findLatestFork(rootDir);
  if (!forkedSessionFile || !existsSync(forkedSessionFile)) {
    console.error(`No forked session file found. Specify one or check ${join(rootDir, REFLECT_SESSIONS_DIR)}`);
    process.exit(1);
  }

  const sessionDate = extractSessionDate(forkedSessionFile);
  const sessionId = `retry-${Date.now()}`;
  const now = new Date();
  const sessionStart = "retry";
  const sessionEnd = now.toTimeString().slice(0, 5);

  console.log(`Root dir:     ${rootDir}`);
  console.log(`Fork file:    ${forkedSessionFile}`);
  console.log(`Session date: ${sessionDate}`);
  console.log(`Mode:         session-end (retry${fresh ? ", fresh provider" : ""})\n`);

  await alignHttpDispatcherWithPi();

  const forkDir = join(rootDir, REFLECT_SESSIONS_DIR);
  // Same sanitization the reflect child applies (backends/reflect-fork.ts):
  // prefix-bound thinking blocks cannot replay under the reflect context on
  // gateways without the drop_block binding, and tool calls flatten to text
  // when the model that will run the reflect speaks openai-completions (its
  // own API for --fresh, the fork's recorded API otherwise).
  const reflectModelApi = fresh
    ? (fastModelOptions.model as { api?: string } | undefined)?.api
    : forkModelApi(forkedSessionFile);
  const flattenTools = reflectModelApi === "openai-completions";
  const sanitizedFork = writeSanitizedFork(forkedSessionFile, { flattenTools });
  const sm = SessionManager.forkFrom(sanitizedFork, rootDir, forkDir);

  const resourceLoader = await createBuddyResourceLoader({
    cwd: rootDir,
    systemPrompt: () => undefined,
  });

  const modelRuntime = await createBuddyModelRuntime();

  const freshModelOptions = fresh
    ? await resolveFastTierModel(rootDir, modelRuntime, "minimal")
    : {};

  if (fresh) {
    const modelId = freshModelOptions.model?.id;
    if (!modelId) {
      console.error("Could not resolve fast-tier model for the configured provider. Check auth and provider settings.");
      process.exit(1);
    }
    console.log(`Model:        ${modelId} (fast tier)\n`);
  }

  console.log("Creating agent session...");

  const { session } = await createAgentSession({
    cwd: rootDir,
    agentDir: buddyAgentDir(),
    resourceLoader,
    sessionManager: sm,
    noTools: "all",
    modelRuntime,
    ...freshModelOptions,
  });

  const events: AgentEvent[] = [];
  const unsub = session.subscribe((event) => {
    events.push(event);
    if (event.type === "text" && typeof event.text === "string") {
      process.stdout.write(event.text);
    }
  });

  console.log("Running reflect prompt...\n");
  const start = Date.now();

  try {
    await session.prompt(buildReflectUserPrompt("session-end"));

    recordSessionUsage(globalConfigDir(), events);

    await commitAll(rootDir, `${GIT_COMMIT_PREFIX} reflect session-end (agent writes)`);

    const raw = collectAssistantText(events);
    const result = raw ? sanitizeReflectOutput(raw) : "";

    if (result) {
      if (!acquireLock(rootDir)) {
        console.error("\nCould not acquire lock for finalization.");
        process.exit(1);
      }
      try {
        const { body, observations } = extractObservationsSection(result);
        appendReflectObservations(rootDir, sessionDate, observations);
        const dailyPath = finalizeReflectToDailyLog({
          rootDir,
          sessionDate,
          sessionHeader: `${sessionStart}–${sessionEnd}`,
          sections: body,
        });
        updateLogsIndexEntry(rootDir, sessionDate);
        logEvent(rootDir, {
          event: "reflect_complete",
          session: sessionId,
          mode: "session-end",
          logPath: dailyPath,
        });
        clearSessionPersistence(rootDir);
        await commitAll(rootDir, `${GIT_COMMIT_PREFIX} session reflect`);

        const elapsed = ((Date.now() - start) / 1000).toFixed(1);
        console.log(`\n\nReflect complete (${elapsed}s). Log: ${dailyPath}`);
      } finally {
        releaseLock(rootDir);
      }
    } else {
      const eventTypes = events.map((e) => e.type);
      const errorEvents = events.filter((e) => (e as any).isError || e.type === "error");
      console.error("\nReflect produced empty output.");
      console.error(`Event count: ${events.length}`);
      console.error(`Event types: ${[...new Set(eventTypes)].join(", ")}`);
      if (errorEvents.length > 0) {
        console.error(`Error events: ${JSON.stringify(errorEvents.slice(0, 3), null, 2)}`);
      }
      for (const ev of events) {
        console.error(`  [${ev.type}] ${JSON.stringify(ev).slice(0, 300)}`);
      }
    }
  } catch (err) {
    logEvent(rootDir, {
      event: "reflect_error",
      session: sessionId,
      mode: "session-end",
      message: err instanceof Error ? err.message : String(err),
    });
    console.error("\nReflect error:", err);
    process.exit(1);
  } finally {
    unsub();
    session.dispose();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
import { forkModelApi, writeSanitizedFork } from "../backends/reflect-fork";
