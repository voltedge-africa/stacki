# Spec Delta

## Purpose

One process holds every editor service and serves the interface to any client on the machine.

## ADDED Requirements

### Requirement: Services run without a window
The server SHALL start, open a project, edit, save and stop with no window, display or Electron
runtime present.

#### Scenario: Headless start
- **WHEN** the server is started on a project from a terminal with no display
- **THEN** it prints an address and answers calls for that project

### Requirement: Only this machine's own clients are served
The server SHALL bind to loopback by default, refuse a request whose Host or Origin is not its
own, and refuse any call without the launch token.

#### Scenario: Another site calls the server
- **WHEN** a page from another origin opens the WebSocket or posts to a route
- **THEN** the server refuses it and performs nothing

#### Scenario: No token
- **WHEN** a local process calls without the token or its cookie
- **THEN** the server refuses it

### Requirement: One project, many clients
Every client connected to a server SHALL see the same open project and receive the same events.

#### Scenario: Two tabs
- **WHEN** one tab saves an edit
- **THEN** the other tab receives the change event

### Requirement: Webstudio apps are served in full
The server SHALL serve installed apps' files, SDK and UI kit, each isolated from the editor's
origin, with every app API the desktop app offered.

#### Scenario: An app panel opens in a browser tab
- **WHEN** a person opens an installed app's panel in a browser
- **THEN** it loads, renders with the UI kit and its API calls answer
