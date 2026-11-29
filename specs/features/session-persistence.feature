# FR-REFLECT-05 — Session path persistence and crash recovery

Feature: Session path persistence and crash recovery
  As a user who might experience app crashes
  I want my session to be recoverable on next boot
  So that conversations are never lost

  Background:
    Given an initialized buddy git repository for session persistence

  Scenario: Session path is persisted at session start
    When a new session starts with file "/tmp/session-abc.jsonl"
    Then consolidation-state.json contains liveSessionFile "/tmp/session-abc.jsonl"

  Scenario: Reflect is requested on shutdown with turns
    Given a session is running with persisted path "/tmp/session-abc.jsonl"
    And at least one turn has completed
    When the app shuts down gracefully
    Then a session-end reflect spawn was requested for "/tmp/session-abc.jsonl"

  Scenario: Crash after shutdown recovers the session on boot
    Given the app was killed leaving live session "/tmp/session-crashed.jsonl" with user messages
    When the app boots
    Then a session-end reflect spawn was requested for "/tmp/session-crashed.jsonl"
    And consolidation-state.json has liveSessionFile cleared

  Scenario: Hard kill before the shutdown path also recovers the session on boot
    # The shutdown handler never ran — no reflect was ever requested. The live
    # path alone marks the session as never ended, which is what a crash or a
    # killed process looks like.
    Given the app was killed leaving live session "/tmp/session-killed.jsonl" with user messages
    When the app boots
    Then a session-end reflect spawn was requested for "/tmp/session-killed.jsonl"
    And consolidation-state.json has liveSessionFile cleared

  Scenario: No recovery when the session's reflect completed normally
    Given a previous session's reflect completed and cleared the live session marker
    When the app boots
    Then no reflect spawn was requested

  Scenario: Killed session with no user messages is cleared without a reflect
    Given the app was killed leaving live session "/tmp/session-empty.jsonl" with no user messages
    When the app boots
    Then no reflect spawn was requested
    And consolidation-state.json has liveSessionFile cleared

  # FR-REFLECT-08
  Scenario: Empty session does not spawn a reflect
    Given a session is running with persisted path "/tmp/session-empty.jsonl"
    And the session has zero completed turns
    When the app shuts down gracefully
    Then no reflect spawn was requested
    And consolidation-state.json has liveSessionFile cleared

  @FR-REFLECT-09
  Scenario: Session with system turns but no user prompts does not spawn reflect
    Given a session is running with persisted path "/tmp/session-orient.jsonl"
    And the session has system-initiated turns but no user prompts
    When the app shuts down gracefully
    Then no reflect spawn was requested
    And consolidation-state.json has liveSessionFile cleared
