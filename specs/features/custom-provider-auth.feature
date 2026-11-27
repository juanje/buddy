@FR-PROVIDER-05
# specs/features/custom-provider-auth.feature — FR-PROVIDER-05.

Feature: Auth health and re-key for custom providers
  As a user with a custom provider registered from a models.json
  I want its credential tracked like a cloud provider's
  So that a rejected token tells me to fix the key, a missing one gates boot
  on the auth card, and a keyless endpoint is left alone

  Background:
    Given a temp buddy config directory

  Scenario: A custom provider with a token is tracked in auth status
    Given provider "custom" is registered in the buddy models file with token "gateway-token"
    When auth status is built
    Then the auth status lists "custom" as authenticated with an API key

  Scenario: A keyless custom provider is a configured state, not a missing credential
    Given provider "custom" is registered in the buddy models file with the keyless placeholder
    When auth status is built
    Then the auth status lists "custom" as configured without a credential
    When the custom provider health check runs
    Then the health check does not mark "custom" for re-authentication
    And the health check did not probe the endpoint

  Scenario: A rejected token surfaces as a re-key prompt in Settings
    Given a custom provider gateway that rejects the token "gateway-token" with HTTP 401
    And provider "custom" is registered in the buddy models file with token "gateway-token"
    When the custom provider health check runs
    Then the health check marks "custom" for re-authentication
    And the auth status lists "custom" as needing re-authentication
    And settings shows the token expired state for "custom"

  Scenario: An unreachable endpoint is not a rejected token
    Given a custom provider gateway that is not running
    And provider "custom" is registered in the buddy models file with token "gateway-token"
    When the custom provider health check runs
    Then the health check does not mark "custom" for re-authentication

  Scenario: Re-importing with a valid token clears the re-key state
    Given a custom provider gateway that rejects the token "old-token" with HTTP 401
    And provider "custom" is registered in the buddy models file with token "old-token"
    When the custom provider health check runs
    Then the health check marks "custom" for re-authentication
    And the user re-imports the models.json file with token "new-token"
    When the custom provider health check runs again
    Then the health check does not mark "custom" for re-authentication
    And the auth status lists "custom" as authenticated with an API key

  Scenario: A custom provider with no credential gates boot on the auth card
    Given provider "custom" is registered in the buddy models file with no credential
    And a reflect failed with auth error naming provider "custom"
    When the app boots after a custom provider auth failure
    Then the chat shows an auth error card before the first prompt
