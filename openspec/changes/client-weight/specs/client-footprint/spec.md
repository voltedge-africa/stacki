# Spec Delta

## Purpose

The interface loads and keeps only what the person is using.

## ADDED Requirements

### Requirement: The start screen loads only itself
With no project open the page SHALL NOT evaluate the project editor's code, and what it evaluates SHALL stay under the budget in `clientWeight.mts`.

#### Scenario: Idle on the start screen
- **WHEN** the app sits on the start screen for a minute
- **THEN** no project-editor chunk has been loaded

### Requirement: Opening a project is not slowed by the diet
The project shell SHALL begin loading the moment a project is chosen, alongside the scan.

#### Scenario: Click a project
- **WHEN** a person clicks a project
- **THEN** the shell's code and the scan start together

### Requirement: Unused panels cost nothing
A panel's code SHALL load when the panel is first shown.

#### Scenario: Project open, nothing clicked
- **WHEN** a project has been open for a minute and only the default panels were shown
- **THEN** no other panel's chunk has been loaded

### Requirement: Savings never cap the person's content
No reduction SHALL lower how much a person can have: undo depth, transcripts, scrollback and items shown stay as they were.

#### Scenario: Long terminal output
- **WHEN** a terminal has ten thousand lines and its tab is hidden then shown
- **THEN** all ten thousand lines are still there
