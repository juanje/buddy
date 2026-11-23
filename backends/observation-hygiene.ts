// backends/observation-hygiene.ts — Observation hygiene pre-computation (FR-CONSOL-17).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, normalize } from "node:path";

import {
  OBSERVATION_RESOLVED_STALE_DAYS,
  OBSERVATION_SEEN_ONCE_STALE_DAYS,
} from "../shared/defaults";
import { MS_PER_DAY } from "../shared/dates";
import { BRAIN_DIR, LOGS_DIR, USER_DIR, dirPrefix } from "../shared/brain-paths";
import { observationsPath } from "./brain-paths";
import { RESOLVED_MARKER_RE, readObservationEntries } from "./observation-entries";

export interface ParsedObservation {
  date: string;
  section: string;
  content: string;
  startLine: number;
  endLine: number;
  seenCount: number;
  isResolved: boolean;
  resolvedDate: string | null;
  referencedPaths: string[];
}

export interface StaleObservations {
  resolvedOlderThan60d: ParsedObservation[];
  seenOnceOlderThan90d: ParsedObservation[];
  nonExistentPaths: ParsedObservation[];
}

const LINK_PATH_RE = /\[[^\]]*\]\(([^)]+)\)/g;

function daysBetween(earlier: string, later: Date): number {
  const start = new Date(`${earlier}T12:00:00`);
  if (Number.isNaN(start.getTime())) return 0;
  return Math.floor((later.getTime() - start.getTime()) / MS_PER_DAY);
}

function extractResolvedDate(text: string, entryDate: string): string | null {
  const match = text.match(RESOLVED_MARKER_RE);
  if (!match) return null;
  return match[1] ?? entryDate;
}

function extractReferencedPaths(text: string): string[] {
  const paths = new Set<string>();
  for (const match of text.matchAll(LINK_PATH_RE)) {
    const raw = match[1]?.trim() ?? "";
    if (!raw || raw.startsWith("http://") || raw.startsWith("https://")) continue;
    paths.add(raw.split("#")[0] ?? raw);
  }
  return [...paths];
}

function resolveObservationPath(rootDir: string, relPath: string): string {
  const cleaned = normalize(relPath.replace(/^\.\//, ""));
  if (cleaned.startsWith(dirPrefix(BRAIN_DIR)) ||
    cleaned.startsWith(dirPrefix(USER_DIR)) ||
    cleaned.startsWith(dirPrefix(LOGS_DIR))) {
    return join(rootDir, cleaned);
  }
  return join(rootDir, BRAIN_DIR, cleaned);
}

function pathExistsInInstance(rootDir: string, relPath: string): boolean {
  return existsSync(resolveObservationPath(rootDir, relPath));
}

export function parseObservations(content: string): ParsedObservation[] {
  return readObservationEntries(content).map((entry) => ({
    date: entry.date,
    section: entry.section,
    content: entry.content,
    startLine: entry.startLine,
    endLine: entry.endLine,
    seenCount: entry.seenCount,
    isResolved: entry.isResolved,
    resolvedDate: extractResolvedDate(entry.content, entry.date),
    referencedPaths: extractReferencedPaths(entry.content),
  }));
}

export function computeStaleObservations(
  parsed: ParsedObservation[],
  rootDir: string,
  now: Date = new Date(),
): StaleObservations {
  const resolvedOlderThan60d: ParsedObservation[] = [];
  const seenOnceOlderThan90d: ParsedObservation[] = [];
  const nonExistentPaths: ParsedObservation[] = [];

  for (const entry of parsed) {
    const missingPaths = entry.referencedPaths.filter((path) => !pathExistsInInstance(rootDir, path));
    if (missingPaths.length > 0) {
      nonExistentPaths.push(entry);
      continue;
    }

    if (entry.isResolved && entry.resolvedDate) {
      if (daysBetween(entry.resolvedDate, now) > OBSERVATION_RESOLVED_STALE_DAYS) {
        resolvedOlderThan60d.push(entry);
      }
      continue;
    }

    if (!entry.isResolved && entry.seenCount <= 1) {
      if (daysBetween(entry.date, now) > OBSERVATION_SEEN_ONCE_STALE_DAYS) {
        seenOnceOlderThan90d.push(entry);
      }
    }
  }

  return { resolvedOlderThan60d, seenOnceOlderThan90d, nonExistentPaths };
}

export function removeObservationEntries(content: string, entries: ParsedObservation[]): string {
  if (entries.length === 0) return content;
  const lines = content.split("\n");
  const toRemove = new Set<number>();
  for (const entry of entries) {
    for (let line = entry.startLine; line <= entry.endLine; line += 1) {
      toRemove.add(line);
    }
  }
  return lines.filter((_, index) => !toRemove.has(index)).join("\n");
}

export function formatStaleObservationsBlock(stale: StaleObservations): string {
  const total =
    stale.resolvedOlderThan60d.length +
    stale.seenOnceOlderThan90d.length +
    stale.nonExistentPaths.length;
  if (total === 0) {
    return "Stale observations (hygiene candidates):\nNone identified.";
  }

  const lines = ["Stale observations (hygiene candidates):"];

  if (stale.nonExistentPaths.length > 0) {
    lines.push(`Non-existent paths (${stale.nonExistentPaths.length}, auto-removed by runner):`);
    for (const entry of stale.nonExistentPaths.slice(0, 20)) {
      lines.push(`- [${entry.section}] ${entry.content.split("\n")[0]}`);
    }
  }

  if (stale.resolvedOlderThan60d.length > 0) {
    lines.push(`Resolved >${OBSERVATION_RESOLVED_STALE_DAYS}d (${stale.resolvedOlderThan60d.length}):`);
    for (const entry of stale.resolvedOlderThan60d.slice(0, 20)) {
      lines.push(`- [${entry.section}] ${entry.content.split("\n")[0]}`);
    }
  }

  if (stale.seenOnceOlderThan90d.length > 0) {
    lines.push(`Seen:1 >${OBSERVATION_SEEN_ONCE_STALE_DAYS}d (${stale.seenOnceOlderThan90d.length}):`);
    for (const entry of stale.seenOnceOlderThan90d.slice(0, 20)) {
      lines.push(`- [${entry.section}] ${entry.content.split("\n")[0]}`);
    }
  }

  return lines.join("\n");
}

export interface ObservationHygieneResult {
  stale: StaleObservations;
  removedCount: number;
  updatedContent: string;
}

/** Parse, auto-remove non-existent-path entries, and return stale lists for the prompt. */
export function runObservationHygiene(rootDir: string, now: Date = new Date()): ObservationHygieneResult {
  const path = observationsPath(rootDir);
  if (!existsSync(path)) {
    return {
      stale: { resolvedOlderThan60d: [], seenOnceOlderThan90d: [], nonExistentPaths: [] },
      removedCount: 0,
      updatedContent: "",
    };
  }

  const original = readFileSync(path, "utf8");
  const parsed = parseObservations(original);
  const stale = computeStaleObservations(parsed, rootDir, now);
  const updatedContent = removeObservationEntries(original, stale.nonExistentPaths);
  if (stale.nonExistentPaths.length > 0) {
    writeFileSync(path, updatedContent.endsWith("\n") ? updatedContent : `${updatedContent}\n`);
  }

  return {
    stale: {
      ...stale,
      nonExistentPaths: stale.nonExistentPaths,
    },
    removedCount: stale.nonExistentPaths.length,
    updatedContent: stale.nonExistentPaths.length > 0 ? updatedContent : original,
  };
}
