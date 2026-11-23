// tests/steps/ripe-observations.steps.ts — FR-BRAIN-05 BDD steps.

import { Given, When, Then } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  extractRipeObservations,
  formatRipeObservationsBlock,
  type RipeObservation,
} from "../../backends/ripe-observations";
import type { BuddyWorld } from "../support/world";

interface RipeWorld extends BuddyWorld {
  buddyDir?: string;
  ripe?: RipeObservation[];
  ripeError?: unknown;
  ripeBlock?: string;
}

const TITLE = "# System observations\n\n";

function observationsFile(world: RipeWorld): string {
  return join(world.buddyDir!, "agent_brain", "observations.md");
}

Given("observations.md has an entry at seen 2 above the first heading", function (this: RipeWorld) {
  writeFileSync(
    observationsFile(this),
    `${TITLE}- **2026-07-01:** Filed by reflect above any heading (seen: 2)\n\n## Skill candidates\n\n`,
  );
});

Given("observations.md has two {string} headings", function (this: RipeWorld, heading: string) {
  writeFileSync(observationsFile(this), `${TITLE}## ${heading}\n\n## ${heading}\n\n`);
});

Given("an entry at seen 2 under the second one", function (this: RipeWorld) {
  appendFileSync(observationsFile(this), "- **2026-07-02:** Pattern under the repeated heading (seen: 2)\n");
});

Given(
  "observations.md has an entry at seen {int} under the heading {string}",
  function (this: RipeWorld, seen: number, heading: string) {
    writeFileSync(
      observationsFile(this),
      `${TITLE}## ${heading}\n\n- **2026-07-03:** Entry under ${heading} (seen: ${seen})\n`,
    );
  },
);

Given(
  "observations.md has an entry at seen 1 with an indented dated bullet at seen 2",
  function (this: RipeWorld) {
    writeFileSync(
      observationsFile(this),
      `${TITLE}## Concept candidates\n\n` +
        "- **2026-07-02:** Parent entry text (seen: 1)\n" +
        "  - **2026-07-03:** seen again in another chat (seen: 2)\n",
    );
  },
);

Given("observations.md has a dated entry at seen 2 inside a fenced code block", function (this: RipeWorld) {
  writeFileSync(
    observationsFile(this),
    `${TITLE}## Concept candidates\n\n**Format:**\n\n` +
      "```markdown\n- **2026-07-02:** Example entry shown to the model (seen: 2)\n```\n",
  );
});

Given(
  "observations.md has no headings and an entry with the count {string}",
  function (this: RipeWorld, count: string) {
    writeFileSync(observationsFile(this), `- **2026-07-02:** Entry with a broken counter ${count}\n`);
  },
);

When("ripe observations are extracted", function (this: RipeWorld) {
  try {
    this.ripe = extractRipeObservations(this.buddyDir!);
  } catch (error) {
    this.ripeError = error;
  }
});

When("the ripe observations block is formatted", function (this: RipeWorld) {
  this.ripeBlock = formatRipeObservationsBlock(extractRipeObservations(this.buddyDir!));
});

Then("the entry is listed as ripe with category {string}", function (this: RipeWorld, category: string) {
  assert.equal(this.ripe?.length, 1, `ripe: ${JSON.stringify(this.ripe)}`);
  assert.equal(this.ripe![0]!.category, category);
});

Then("exactly {int} entry is listed as ripe", function (this: RipeWorld, count: number) {
  assert.equal(this.ripe?.length, count, `ripe: ${JSON.stringify(this.ripe)}`);
});

Then("its text is the first line of the parent entry", function (this: RipeWorld) {
  assert.equal(this.ripe?.[0]?.text, "- **2026-07-02:** Parent entry text (seen: 1)");
});

Then("its count is {int}", function (this: RipeWorld, count: number) {
  assert.equal(this.ripe?.[0]?.seenCount, count);
});

Then("no entry is listed as ripe", function (this: RipeWorld) {
  assert.deepEqual(this.ripe ?? [], []);
});

Then("no error is raised", function (this: RipeWorld) {
  assert.equal(this.ripeError, undefined);
  assert.ok(this.ripe, "extraction did not return a list");
});

Then("the block contains {string}", function (this: RipeWorld, text: string) {
  assert.ok(this.ripeBlock?.includes(text), `block: ${this.ripeBlock}`);
});
