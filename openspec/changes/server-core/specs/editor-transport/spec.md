# Spec Delta

## Purpose

A page reaches every editor call and event the same way in a shell window and in a browser tab.

## ADDED Requirements

### Requirement: The whole contract is reachable from a page
A page with no preload SHALL be able to make every invoke call, one-way send and event
subscription of the `PreloadBridge` contract.

#### Scenario: Contract coverage
- **WHEN** the bridge table is compared with `PreloadBridge`
- **THEN** no method or event is missing, at compile time

### Requirement: Values survive the wire unchanged
A value sent over the transport SHALL arrive equal to what was sent, including `undefined`
inside arrays and objects, bytes, and an error's message. No size limit applies.

#### Scenario: Round trip
- **WHEN** a payload holding `undefined` in an array, a byte array and nested objects is sent
- **THEN** the receiver gets a deeply equal value

#### Scenario: Large payload
- **WHEN** a payload of hundreds of megabytes is sent
- **THEN** it arrives whole

### Requirement: A lost connection is plain
When the connection drops, pending calls SHALL fail with a clear error and the page SHALL
reconnect and resume events without a reload.

#### Scenario: Server restarts
- **WHEN** the server restarts while a page is open
- **THEN** pending calls fail, the page reconnects, and later calls succeed
