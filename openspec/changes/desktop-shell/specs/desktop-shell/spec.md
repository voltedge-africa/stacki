# Spec Delta

## Purpose

A light native window on the editor server, with the few services only a native app can give.

## ADDED Requirements

### Requirement: The window shows within the launch limit
From starting the app to the window being shown SHALL take under 5 seconds on the reference machine.

#### Scenario: Cold launch
- **WHEN** the app is started with nothing running
- **THEN** its window is shown in under 5 seconds

### Requirement: One instance per profile
A second launch SHALL hand its arguments to the running instance and exit; a stale lock SHALL be replaced.

#### Scenario: Second launch with a folder
- **WHEN** the app is started with a folder while it is already running
- **THEN** the running window opens that folder and no second server starts

#### Scenario: Stale lock
- **WHEN** the lock names a process that is gone
- **THEN** the launch replaces it and starts normally

### Requirement: Nothing outlives the app
Closing the window, a crash of either side, or a termination signal SHALL leave no server, shell or helper process running.

#### Scenario: Server dies
- **WHEN** the server process is killed
- **THEN** the window closes with a message and no process remains

### Requirement: Native services are optional
Every native service SHALL answer through the server, and its absence SHALL be a value the interface can act on.

#### Scenario: Pick a folder in the shell
- **WHEN** the interface asks for a folder and a shell is attached
- **THEN** the native picker opens and its choice is returned

#### Scenario: No shell
- **WHEN** the same request is made from a browser tab
- **THEN** the bridge reports no shell and the in-app browser is used

### Requirement: Links open the app
A `webstudio://` link SHALL reach the running app, or start it, on each platform.

#### Scenario: Link while running
- **WHEN** a `webstudio://` link is opened while the app runs
- **THEN** the app shows its confirmation for that link
