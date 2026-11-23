// backends/ripe-observations.ts — Ripe observation extraction for consolidation Step 7.

import { existsSync, readFileSync } from "node:fs";

import { RIPE_OBSERVATION_MIN_SEEN } from "../shared/defaults";
import { observationsPath } from "./brain-paths";
import { readObservationEntries, type ObservationCategory } from "./observation-entries";

export type RipeObservationCategory = ObservationCategory;

export interface RipeObservation {
  category: RipeObservationCategory;
  text: string;
  seenCount: number;
}

export function extractRipeObservations(rootDir: string): RipeObservation[] {
  const path = observationsPath(rootDir);
  if (!existsSync(path)) return [];

  return readObservationEntries(readFileSync(path, "utf8"))
    .filter((entry) => !entry.inResolvedSection && !entry.isResolved && entry.seenCount >= RIPE_OBSERVATION_MIN_SEEN)
    .map((entry) => ({
      category: entry.category,
      text: entry.content.split("\n")[0]?.trim() ?? entry.content,
      seenCount: entry.seenCount,
    }));
}

export function formatRipeObservationsBlock(observations: RipeObservation[]): string {
  if (observations.length === 0) {
    return "Ripe observations (Step 7 — act on each):\nNone at seen 2+.";
  }

  const lines = ["Ripe observations (Step 7 — act on each):"];
  for (const obs of observations) {
    lines.push(`- [${obs.category}] (seen: ${obs.seenCount}) ${obs.text}`);
  }
  return lines.join("\n");
}
