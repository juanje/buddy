@FR-PROVIDER-03
# specs/features/provider-unreachable.feature — FR-PROVIDER-03.

Feature: Legible failure when the endpoint is unreachable
  As a user registering or chatting through a custom provider
  I want failures that name the endpoint and say why they failed
  So that I know whether to start my local server or fix my token

  Background:
    Given a temp buddy config directory

  Scenario: A stopped local server is named, not "fetch failed"
    Given a local model endpoint that is not running
    And a models.json file defining provider "custom" pointing at that endpoint
    And the user enters the token "gateway-token" with the import
    When the user registers the provider by importing the models.json file
    Then the import fails with an error naming the endpoint
    And the error says the connection was refused
    And the error is not an API key rejection
    And nothing is written to the buddy models file

  Scenario: A DNS failure is named distinctly
    Given a models.json file defining provider "custom" at a hostname that does not resolve
    And the user enters the token "gateway-token" with the import
    When the user registers the provider by importing the models.json file
    Then the import fails with an error naming the endpoint
    And the error says the address could not be resolved
    And nothing is written to the buddy models file

  Scenario: A stalled endpoint times out visibly instead of hanging
    Given a local model endpoint that never responds
    And a models.json file defining provider "custom" pointing at that endpoint
    And the user enters the token "gateway-token" with the import
    When the user registers the provider by importing the models.json file
    Then the import fails with an error naming the endpoint
    And the error says the endpoint did not respond
    And nothing is written to the buddy models file

  Scenario: A rejected token is distinguishable from an unreachable endpoint
    Given a local model endpoint that rejects the API key with HTTP 401
    And a models.json file defining provider "custom" pointing at that endpoint
    And the user enters the token "wrong-token" with the import
    When the user registers the provider by importing the models.json file
    Then the import fails with an error saying the token was rejected
    And the error does not say the endpoint could not be reached
    And nothing is written to the buddy models file

  Scenario: An anthropic-messages gateway is probed with its own auth shape
    Given a local model endpoint that only accepts anthropic-style auth
    And a models.json file defining provider "gateway" with api "anthropic-messages" pointing at that endpoint
    And the user enters the token "gateway-token" with the import
    When the user registers the provider by importing the models.json file
    Then the import succeeds
    And the probe reached the endpoint with an anthropic-style auth header

  Scenario: Mid-session endpoint loss shows a recoverable chat error naming the URL
    Given the chat is connected with custom provider "custom" at url "http://127.0.0.1:11434/v1"
    When the endpoint goes down and the provider fails with "fetch failed"
    Then the chat shows a recoverable error naming the endpoint URL
    And the error guides the user to check the server at that URL
    And dismissing the error keeps the chat usable
