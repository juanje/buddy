// tests/unit/observation-entries.test.ts — FR-BRAIN-05 / FR-CONSOL-17: one reader for observations.md.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readObservationEntries } from "../../backends/observation-entries";
import { parseObservations } from "../../backends/observation-hygiene";
import { extractRipeObservations } from "../../backends/ripe-observations";

const dirs: string[] = [];

function rootWith(observations: string): string {
  const root = mkdtempSync(join(tmpdir(), "buddy-observations-"));
  dirs.push(root);
  mkdirSync(join(root, "agent_brain"), { recursive: true });
  writeFileSync(join(root, "agent_brain", "observations.md"), observations);
  return root;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("readObservationEntries", () => {
  it("files an entry above the first heading as uncategorised", () => {
    const [entry] = readObservationEntries("# Title\n\n- **2026-07-01:** Above (seen: 2)\n\n## Skill candidates\n");
    expect(entry?.category).toBe("uncategorised");
    expect(entry?.section).toBe("uncategorised");
  });

  it("reads entries under every occurrence of a known heading", () => {
    const entries = readObservationEntries(
      "## Concept candidates\n\n- **2026-07-01:** First (seen: 1)\n\n## Concept candidates\n\n- **2026-07-02:** Second (seen: 2)\n",
    );
    expect(entries.map((e) => [e.category, e.seenCount])).toEqual([
      ["concept", 1],
      ["concept", 2],
    ]);
  });

  it("files an entry under an unknown heading as uncategorised", () => {
    const [entry] = readObservationEntries("## Staleness signals\n\n- **2026-07-01:** Odd (seen: 3)\n");
    expect(entry?.category).toBe("uncategorised");
  });

  it("does not let an entry leak into the next section", () => {
    const entries = readObservationEntries(
      "## Rule candidates\n\n- **2026-07-01:** Rule (seen: 1)\n\n## Process candidates\n\n- **2026-07-02:** Process (seen: 1)\n",
    );
    expect(entries.map((e) => e.category)).toEqual(["rule", "process"]);
  });

  it("keeps an indented dated bullet inside the entry above it", () => {
    const entries = readObservationEntries(
      "## Skill candidates\n\n- **2026-07-02:** Parent (seen: 1)\n  - **2026-07-03:** again (seen: 2)\n  - 2026-07-04: more (seen: 4)\n",
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.seenCount).toBe(4);
    expect(entries[0]?.content.split("\n")[0]).toBe("- **2026-07-02:** Parent (seen: 1)");
  });

  it("marks entries under Resolved", () => {
    const entries = readObservationEntries(
      "## Skill candidates\n\n- **2026-07-01:** Open (seen: 2)\n\n## Resolved\n\n- **2026-07-02:** Done (seen: 3)\n",
    );
    expect(entries.map((e) => e.inResolvedSection)).toEqual([false, true]);
  });

  it("ignores everything inside a fenced code block, headings included", () => {
    const entries = readObservationEntries(
      "## Skill candidates\n\n```markdown\n## Rule candidates\n- **2026-07-02:** Example (seen: 2)\n```\n\n- **2026-07-03:** Real (seen: 1)\n",
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.category).toBe("skill");
    expect(entries[0]?.content).not.toContain("```");
  });

  it("reads a count that is not a number as no count", () => {
    const [entry] = readObservationEntries("- **2026-07-01:** Broken (seen: many) (seen: )\n");
    expect(entry?.seenCount).toBe(0);
  });

  it("ends an entry at an unindented line that is not a new entry", () => {
    const entries = readObservationEntries(
      "## Skill candidates\n\n- **2026-07-01:** Entry (seen: 1)\n\nA paragraph that mentions (seen: 9)\n",
    );
    expect(entries[0]?.seenCount).toBe(1);
  });

  it("reports zero-based line ranges", () => {
    const entries = readObservationEntries("## Skill candidates\n\n- **2026-07-01:** A (seen: 1)\n  - cont\n- **2026-07-02:** B (seen: 1)\n");
    expect(entries.map((e) => [e.startLine, e.endLine])).toEqual([
      [2, 3],
      [4, 4],
    ]);
  });
});

describe("the two readers agree", () => {
  const FILE = [
    "# System observations",
    "",
    "- **2026-07-01:** Above the headings (seen: 2) → **resolved 2026-07-09**",
    "- **2026-07-02:** Plain marker (seen: 3) → resolved 2026-07-09",
    "- **2026-07-03:** Ripe above (seen: 2)",
    "",
    "## Staleness signals",
    "",
    "- **2026-07-04:** Ripe unknown (seen: 5)",
    "",
    "## Resolved",
    "",
    "- **2026-07-05:** Done (seen: 4)",
    "",
  ].join("\n");

  it("lists as ripe what hygiene parses, minus resolved ones", () => {
    const ripe = extractRipeObservations(rootWith(FILE));
    expect(ripe.map((r) => r.text)).toEqual([
      "- **2026-07-03:** Ripe above (seen: 2)",
      "- **2026-07-04:** Ripe unknown (seen: 5)",
    ]);
    expect(ripe.map((r) => r.category)).toEqual(["uncategorised", "uncategorised"]);
  });

  it("parses the same entries for hygiene", () => {
    const parsed = parseObservations(FILE);
    expect(parsed.map((p) => p.date)).toEqual(["2026-07-01", "2026-07-02", "2026-07-03", "2026-07-04", "2026-07-05"]);
    expect(parsed.map((p) => p.isResolved)).toEqual([true, true, false, false, false]);
  });
});
