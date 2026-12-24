# Spec Delta

## Purpose

The server does its operating-system jobs with plain Node, on Linux, macOS and Windows.

## ADDED Requirements

### Requirement: Deleted files go to the bin
A file the editor deletes SHALL go to the user's bin and be restorable from it, and SHALL NOT be deleted permanently when that fails.

#### Scenario: Delete an asset
- **WHEN** a person deletes an asset
- **THEN** it is in the bin with its original path recorded

#### Scenario: The bin is unavailable
- **WHEN** the move to the bin fails
- **THEN** the file stays and the failure is reported

### Requirement: Secrets are sealed
A stored secret SHALL be unreadable without the user's key, and the interface SHALL be told when only file permissions protect it.

#### Scenario: Keyring present
- **WHEN** a secret is saved on a machine with a keyring
- **THEN** the stored value cannot be read without the keyring's key

#### Scenario: An Electron-era value
- **WHEN** a value sealed by the old app is found
- **THEN** it is recognised as old and the person is asked to connect again

### Requirement: Captures need no window
Project thumbnails and audit measurements SHALL work with no window of the app's own, and their absence SHALL be a value.

#### Scenario: A browser is installed
- **WHEN** a project card needs a thumbnail
- **THEN** one is captured headless and no browser process remains afterwards

#### Scenario: No browser
- **WHEN** no Chromium-family browser is found
- **THEN** the caller is told and shows a plain card

### Requirement: Folders of any size can be browsed
The folder listing for the in-app picker SHALL work for a folder with any number of entries.

#### Scenario: A very large folder
- **WHEN** a folder with a million entries is listed
- **THEN** pages arrive by cursor and none is refused or truncated
