# Spec Delta

## Purpose

The app is built and installed without Electron, and a person's data comes with them.

## ADDED Requirements

### Requirement: The app contains no Electron
The built app and the repository's dependencies SHALL NOT include Electron or a bundled Chromium.

#### Scenario: Dependency check
- **WHEN** the dependency tree and the app folder are inspected
- **THEN** neither contains Electron

### Requirement: A person's settings carry over
After updating from an Electron build, settings and recent projects SHALL be present without any step by the person.

#### Scenario: First launch after updating
- **WHEN** a person with existing settings starts the new app
- **THEN** their recent projects and settings are shown

### Requirement: Old sealed secrets are handled plainly
A secret the old app sealed SHALL NOT be lost silently: the person SHALL be told which connections to connect again.

#### Scenario: A stored CMS connection
- **WHEN** the new app finds a connection sealed by the old app
- **THEN** it shows the connection as needing to be connected again

### Requirement: The server runs on its own
The server SHALL be startable without the desktop app, to use from a browser.

#### Scenario: Server only
- **WHEN** a person runs the server command with a project folder
- **THEN** they can open the editor in a browser at the printed address
