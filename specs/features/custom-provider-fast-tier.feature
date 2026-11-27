@FR-PROVIDER-04
# specs/features/custom-provider-fast-tier.feature — FR-PROVIDER-04.

Feature: Fast-tier fallback for custom providers
  As a user whose assistant runs on a custom provider
  I want lightweight maintenance work to use my configured model with thinking off
  So that reflect and consolidation keep working instead of failing with no model

  Background:
    Given a temp instance whose active provider is the custom provider "custom"
    And the runtime lists model "gateway-model" for provider "custom" as the configured model

  Scenario: Fast tier resolves to the configured model with thinking off
    When a fast-tier model is resolved for checkpoint reflect
    Then it resolves to the configured model "gateway-model"
    And the thinking level is "off"

  Scenario: Fast tier falls back to low when the model does not support off
    Given the model's thinkingLevelMap maps "off" to null
    When a fast-tier model is resolved for checkpoint reflect
    Then it resolves to the configured model "gateway-model"
    And the thinking level is "low"

  Scenario: Fast tier sets no thinking override when neither off nor low is supported
    Given the model's thinkingLevelMap maps "off" to null
    And the model's thinkingLevelMap maps "low" to null
    When a fast-tier model is resolved for checkpoint reflect
    Then it resolves to the configured model "gateway-model"
    And no thinking override is set

  Scenario: Compaction checkpoints use the same fast-tier resolution
    When a fast-tier model is resolved for a compaction checkpoint
    Then it resolves to the configured model "gateway-model"
    And the thinking level is "off"

  Scenario Outline: Consolidation depths 1 and 2 complete on a custom provider
    When the depth model is resolved for depth <depth>
    Then it resolves to the configured model "gateway-model"
    And the thinking level is "off"

    Examples:
      | depth |
      | 1 |
      | 2 |

  Scenario: Consolidation depth 3 uses the configured model with default thinking
    When the depth model is resolved for depth 3
    Then no model override is set
    And no thinking override is set
