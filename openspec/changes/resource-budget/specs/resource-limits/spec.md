# Spec Delta

## Purpose

The owner's limits hold, and a report proves it.

## ADDED Requirements

### Requirement: Idle memory is under 300 MB
All of the app's processes together, without the Astro dev server, SHALL use under 300 MB at idle, on the start screen and with a project open.

#### Scenario: Start screen
- **WHEN** the app has sat on the start screen for 60 seconds
- **THEN** the summed proportional memory is under 300 MB

#### Scenario: Project open and untouched
- **WHEN** a project has been open and untouched for 60 seconds
- **THEN** the summed proportional memory, without the dev server, is under 300 MB

### Requirement: Full load is under 1 GB
Under the scripted full-load session the app's processes together SHALL stay under 1 GB.

#### Scenario: Full-load session
- **WHEN** the session has opened every panel, browsed the palette, filled a terminal, run a chat and an app, and used dictation
- **THEN** the summed proportional memory never exceeded 1 GB

### Requirement: The app is quick to start and to open
Launch SHALL take under 5 seconds, interactive under 10 seconds, and opening a project under 10 seconds.

#### Scenario: Cold launch
- **WHEN** the app is started cold
- **THEN** the window shows in under 5 seconds and answers input in under 10 seconds

#### Scenario: Open a project
- **WHEN** a person opens the reference project
- **THEN** the canvas answers a selection in under 10 seconds

### Requirement: A missed limit fails the check
The resource report SHALL fail when any limit is missed and SHALL state each measured figure.

#### Scenario: A change adds 50 MB at idle
- **WHEN** the report runs on a build over a limit
- **THEN** it exits with failure and names the limit and the figure
