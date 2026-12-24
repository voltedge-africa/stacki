# Spec Delta

## Purpose

A browser tab and the desktop window can do the same things.

## ADDED Requirements

### Requirement: Every command is reachable without a native menu
Every command of the application menu SHALL be reachable from the page by menu and, where the client allows, by key.

#### Scenario: Undo in a browser tab
- **WHEN** a person presses the undo shortcut on the canvas in a browser
- **THEN** the last edit is undone

### Requirement: Projects can be opened and created from any client
A person SHALL be able to choose a folder on the server's machine, and bring files from their own device, from any client.

#### Scenario: Open a folder from a browser
- **WHEN** a person chooses Open project in a browser tab
- **THEN** an in-app browser lets them pick a folder and the project opens

#### Scenario: Drop an image from another device
- **WHEN** a person drops an image file onto the assets panel in a browser
- **THEN** the file is uploaded and appears in the project

### Requirement: The interface works in the system webview and in current browsers
The interface SHALL work in WebKitGTK, WKWebView, WebView2, Chromium, Firefox and Safari, without errors from missing engine features.

#### Scenario: Text editing in Firefox
- **WHEN** a person clicks into text on the canvas in Firefox
- **THEN** the caret lands where they clicked and no error is thrown

### Requirement: Captures work in every client
AI screenshots and an app's canvas snapshot SHALL work in every client.

#### Scenario: App asks for a snapshot in a browser tab
- **WHEN** an installed app calls `canvas.snapshot`
- **THEN** it receives an image of the canvas

### Requirement: Preferences survive
A person's preferences SHALL be the same after a relaunch and in a second client of the same server.

#### Scenario: Relaunch on another port
- **WHEN** the server starts on a different port
- **THEN** panel layout and preferences are as the person left them
