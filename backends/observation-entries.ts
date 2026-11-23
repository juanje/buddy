// backends/observation-entries.ts — The one reader of agent_brain/observations.md
// (FR-BRAIN-05, FR-CONSOL-17). Ripe extraction and hygiene both read entries through it.

export type ObservationCategory = "skill" | "rule" | "concept" | "structure" | "process" | "uncategorised";

export interface ObservationEntry {
  /** The entry's own date, from its first line. */
  date: string;
  /** The entry's lines, trimmed. */
  content: string;
  /** Zero-based line indexes in the file, both inclusive. */
  startLine: number;
  endLine: number;
  category: ObservationCategory;
  /** The known heading the entry sits under, `Resolved`, or `uncategorised`. */
  section: string;
  inResolvedSection: boolean;
  /** The highest `(seen: N)` in the entry; 0 when none is a number. */
  seenCount: number;
  /** Whether the entry carries a `→ resolved` marker. */
  isResolved: boolean;
}

const KNOWN_SECTIONS: Array<{ name: string; category: ObservationCategory }> = [
  { name: "Skill candidates", category: "skill" },
  { name: "Rule candidates", category: "rule" },
  { name: "Concept candidates", category: "concept" },
  { name: "Structure candidates", category: "structure" },
  { name: "Process candidates", category: "process" },
];

const RESOLVED_SECTION = "Resolved";
const UNCATEGORISED = "uncategorised";

const ENTRY_START_RE = /^- \*\*(\d{4}-\d{2}-\d{2}):\*\*/;
const SEEN_COUNT_RE = /\(seen:\s*(\d+)\)/gi;
const FENCE_RE = /^\s*(```|~~~)/;
/** The resolved marker; `resolvedDate` readers share it. */
export const RESOLVED_MARKER_RE = /→\s*\*?\*?resolved(?:\s+(\d{4}-\d{2}-\d{2}))?/i;

export function maxSeenCount(text: string): number {
  let max = 0;
  for (const match of text.matchAll(SEEN_COUNT_RE)) {
    const count = Number.parseInt(match[1] ?? "", 10);
    if (Number.isFinite(count) && count > max) max = count;
  }
  return max;
}

function startsWithName(heading: string, name: string): boolean {
  return new RegExp(`^${name}\\b`, "i").test(heading);
}

export function readObservationEntries(content: string): ObservationEntry[] {
  const lines = content.split("\n");
  const entries: ObservationEntry[] = [];

  let category: ObservationCategory = UNCATEGORISED;
  let section = UNCATEGORISED;
  let inResolvedSection = false;
  let inFence = false;

  let current: string[] = [];
  let start = 0;
  let lastNonBlank = 0;

  const close = (endLine: number) => {
    if (current.length === 0) return;
    const text = current.join("\n").trim();
    const date = ENTRY_START_RE.exec(text)?.[1];
    if (date) {
      entries.push({
        date,
        content: text,
        startLine: start,
        endLine,
        category,
        section,
        inResolvedSection,
        seenCount: maxSeenCount(text),
        isResolved: RESOLVED_MARKER_RE.test(text),
      });
    }
    current = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";

    if (FENCE_RE.test(line)) {
      close(lastNonBlank);
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const heading = /^## (.*)$/.exec(line);
    if (heading) {
      close(lastNonBlank);
      const name = (heading[1] ?? "").trim();
      const known = KNOWN_SECTIONS.find((s) => startsWithName(name, s.name));
      inResolvedSection = startsWithName(name, RESOLVED_SECTION);
      category = known?.category ?? UNCATEGORISED;
      section = known?.name ?? (inResolvedSection ? RESOLVED_SECTION : UNCATEGORISED);
      continue;
    }

    if (ENTRY_START_RE.test(line)) {
      close(i - 1);
      start = i;
      current = [line];
      lastNonBlank = i;
      continue;
    }

    if (current.length === 0) continue;
    if (line.trim() === "") {
      current.push(line);
    } else if (/^\s/.test(line)) {
      current.push(line);
      lastNonBlank = i;
    } else {
      close(lastNonBlank);
    }
  }
  close(lastNonBlank);

  return entries;
}
