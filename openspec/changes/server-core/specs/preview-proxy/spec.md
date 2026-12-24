# Spec Delta

## Purpose

The previewed site appears in the canvas with selection, measuring, drag and inline text, in any
client, without sharing an origin with the editor.

## ADDED Requirements

### Requirement: The site is framed from its own origin
The preview SHALL be served on a different origin from the interface, with framing headers
removed and live reload working.

#### Scenario: A site that forbids framing
- **WHEN** the site sends `X-Frame-Options: DENY`
- **THEN** the canvas still shows it

### Requirement: The canvas works without a preload
The canvas frame script SHALL be delivered by the proxy and SHALL run before the site's scripts.

#### Scenario: Select and edit
- **WHEN** a person clicks an element on the canvas in a browser tab and types in it
- **THEN** the element is selected and the text reaches the file on disk

#### Scenario: A site with a strict content security policy
- **WHEN** the site's policy would block an injected script
- **THEN** the frame script still runs and the rest of the policy holds
