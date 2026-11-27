@FR-PROVIDER-01
# specs/features/custom-provider.feature — FR-PROVIDER-01.

Feature: Register and use a custom provider end to end
  As a user with an internal API gateway or a local model server
  I want to register it in Buddy by importing a models.json file
  So that my assistant can use my provider, not only the built-in ones

  Background:
    Given a temp buddy config directory
    And a models.json file defining provider "custom" at a local test endpoint

  Scenario: A valid models.json is imported from Settings
  Given the general settings panel is open
    When the user imports the models.json file in settings
    Then the import succeeds
    And the provider is merged into the buddy models file
    And the model runtime lists the provider and its models

  Scenario: Registration is reachable from the setup wizard
    Given the setup wizard is on the provider step with a custom API path
    When the user imports the models.json file in the wizard's custom API path
    Then the import succeeds
    And the wizard can proceed to the model step
    And the provider is merged into the buddy models file

  Scenario Outline: An invalid models.json is rejected before anything is written
    When the user imports a models.json file that <problem>
    Then the import fails with an error naming the problem
    And nothing is written to the buddy models file

    Examples:
      | problem |
      | does not parse as JSON |
      | has a provider without a baseUrl |
      | has a provider with an unsupported api |
      | has a model without a contextWindow |
      | reuses a built-in provider id |
      | points at a cloud metadata address |

  Scenario: An import replaces the entry with the same id and leaves the rest alone
    Given the buddy models file already defines provider "other-gateway"
    When the user imports a models.json file defining provider "custom" again
    Then the provider is merged into the buddy models file
    And the existing "other-gateway" entry is left alone

  Scenario: A token is stored in the auth file under the provider id
    Given the general settings panel is open
    Given the user enters the token "gateway-token" with the import
    When the user imports the models.json file in settings
    Then the import succeeds
    And the token is stored in the auth file under the provider id
    And the auth file has restrictive permissions

  Scenario: A keyless endpoint gets a placeholder API key, not a fabricated auth entry
    Given the general settings panel is open
    When the user imports the models.json file in settings
    Then the import succeeds
    And the merged provider entry carries a placeholder apiKey
    And nothing is stored in the buddy auth file

  Scenario: A local server without compat flags gets the local-server defaults
    Given the general settings panel is open
    When the user imports the models.json file in settings
    Then the import succeeds
    And the merged provider entry carries the local-server compat defaults

  Scenario: A runtime error after the import is surfaced to the user
    Given the general settings panel is open
    Given the model runtime drops the provider after the import
    When the user imports the models.json file in settings
    Then the import fails with the runtime's error

  Scenario: The registered provider receives an actual chat request
    Given the general settings panel is open
    When the user imports the models.json file in settings
    And a session is started with the registered provider and model
    And the user sends a chat message
    Then an actual request reaches the endpoint
