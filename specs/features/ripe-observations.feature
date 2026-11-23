# specs/features/ripe-observations.feature

Feature: Ripe observations (FR-BRAIN-05)
  As the Buddy worker
  I want every observation at seen 2+ listed before consolidation
  So that the LLM acts on it wherever it sits in observations.md

  Background:
    Given a buddy directory prepared for consolidation depth features

  @FR-BRAIN-05
  Scenario: An entry above the first heading is ripe
    Given observations.md has an entry at seen 2 above the first heading
    When ripe observations are extracted
    Then the entry is listed as ripe with category "uncategorised"

  @FR-BRAIN-05
  Scenario: An entry under a repeated category heading is ripe
    Given observations.md has two "Concept candidates" headings
    And an entry at seen 2 under the second one
    When ripe observations are extracted
    Then the entry is listed as ripe with category "concept"

  @FR-BRAIN-05
  Scenario: An entry under an unknown heading is ripe
    Given observations.md has an entry at seen 3 under the heading "Staleness signals"
    When ripe observations are extracted
    Then the entry is listed as ripe with category "uncategorised"

  @FR-BRAIN-05
  Scenario: An indented dated bullet belongs to the entry above it
    Given observations.md has an entry at seen 1 with an indented dated bullet at seen 2
    When ripe observations are extracted
    Then exactly 1 entry is listed as ripe
    And its text is the first line of the parent entry
    And its count is 2

  @FR-BRAIN-05
  Scenario: A resolved section holds no ripe entries
    Given observations.md has an entry at seen 3 under the heading "Resolved"
    When ripe observations are extracted
    Then no entry is listed as ripe

  @FR-BRAIN-05
  Scenario: An example inside a code block is not an entry
    Given observations.md has a dated entry at seen 2 inside a fenced code block
    When ripe observations are extracted
    Then no entry is listed as ripe

  @FR-BRAIN-05
  Scenario: A file with no headings and a malformed count does not fail
    Given observations.md has no headings and an entry with the count "(seen: many)"
    When ripe observations are extracted
    Then no entry is listed as ripe
    And no error is raised

  @FR-BRAIN-05
  Scenario: The ripe block names an uncategorised entry
    Given observations.md has an entry at seen 2 above the first heading
    When the ripe observations block is formatted
    Then the block contains "[uncategorised] (seen: 2)"
