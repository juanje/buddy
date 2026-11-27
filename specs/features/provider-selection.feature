@FR-PROVIDER-02
# specs/features/provider-selection.feature — FR-PROVIDER-02.

Feature: Provider and model selection with dynamic provider ids
  As a user with a custom provider registered in Buddy
  I want to select it and its models like any built-in provider
  So that Settings and the wizard represent the provider I actually use

  Background:
    Given a temp buddy config directory
    And a models.json file defining provider "enmaas" at a local test endpoint

  Scenario: The wizard offers the imported provider and lists its models
    Given the setup wizard is on the provider step with a custom API path
    When the user imports the models.json file in the wizard's custom API path
    Then the import succeeds
    And the wizard offers the imported provider for selection
    When the user selects the "enmaas" provider in the wizard
    Then the wizard can proceed to the model step
    And the model step lists the provider's models from models.json

  Scenario: A free-form model id is accepted when the model is not listed
    Given the setup wizard is on the model step with provider "enmaas"
    When the wizard loads the model list
    And the user types the model id "not-in-the-list"
    Then the wizard accepts the model id
    When the user finishes the wizard
    And the finished setup config carries provider "enmaas" and model "not-in-the-list"

  Scenario: Settings lists the custom provider in the provider dropdown
    Given the general settings panel is wired to the provider backend
    And the provider "enmaas" is registered
    When the user reopens the settings panel
    Then the provider dropdown lists the authenticated cloud providers
    And the provider dropdown lists the custom provider "enmaas"
    And the settings model list includes the provider's models from models.json

  Scenario: The provider dropdown is built from the provider list, not the model list
    Given the general settings panel is wired to the provider backend
    And the provider "enmaas" is registered
    And the model runtime lists no models for the provider
    When the user reopens the settings panel
    Then the provider dropdown lists the custom provider "enmaas"

  Scenario: Switching to the custom provider in Settings persists the choice
    Given the general settings panel is wired to the provider backend
    And the provider "enmaas" is registered
    When the user switches the settings provider to "enmaas" and model "test-model"
    Then the model switch is sent to the worker with provider "enmaas"
    And the last selected model for "enmaas" is remembered

  Scenario: An existing buddy instance on a custom provider is adopted as-is
    Given a buddy instance exists at the wizard location using provider "enmaas" and model "test-model"
    And the provider "enmaas" is registered
    When the user imports the existing buddy instance
    Then the wizard adopts the instance without asking for a provider
