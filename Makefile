# Webstudio: the front door for working on this repository and for installing Webstudio on this workstation.
# `make` lists the targets. Each one calls a script of package.json or of scripts/ and desktop/scripts/, which stay
# TypeScript (AGENTS.md §17): nothing is built or checked here that they do not do.
.DEFAULT_GOAL := help
.PHONY: help setup build app serve check test package report install link uninstall

# The version the package folder is named after.
VERSION := $(shell bun -p "require('./package.json').version")
# What 'make package' makes: the app folder a person can start, with its own runtime, server, launcher and shell.
PACKAGE := release/desktop/webstudio-$(VERSION)-linux-x64

# Where 'make install' puts the app and the 'webstudio' command. Settings and projects are not kept here: the app keeps
# its own in ~/.config/Webstudio, and they outlast an uninstall.
WEBSTUDIO_HOME  ?= $(or $(XDG_DATA_HOME),$(HOME)/.local/share)/webstudio
WEBSTUDIO_BIN   ?= $(HOME)/.local/bin
SYSTEMD_USER ?= $(or $(XDG_CONFIG_HOME),$(HOME)/.config)/systemd/user

# Where the server listens, the name other computers open it by and the project it opens are settings, not variables
# of this file: they are in ~/.config/Webstudio/webstudio.toml, which 'make install' makes and 'webstudio settings' prints.
# 'make serve' reads the same file; PORT and ROOT say otherwise for that one run.

# What 'make serve' runs. It is built when it is not there; after a change to the source, 'make build' makes it again.
SERVER := dist/electron/serve.js

help: ## list the targets
	@awk -F ':.*## ' '/^[a-z0-9-]+:.*## / { printf "  %-10s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

setup: ## install the dependencies as the lockfile names them, build the runtime and install the git hooks
	bun install --frozen-lockfile

build: ## build the server, the launcher's parts and the page into dist/
	bun run build

app: ## build, then open the desktop app from this checkout: the real window on the real server
	bun run app:start

$(SERVER):
	bun run build

serve: $(SERVER) ## serve what is built to a browser, as the settings file says, building only when nothing is built; ROOT=<project> and PORT=<port> say otherwise
	bun $(SERVER) $(if $(ROOT),"$(abspath $(ROOT))") $(if $(PORT),--port=$(PORT))

check: ## the static checks on the whole tree: types, lint, format, repository policy and Studio; runs no tests
	bun run check:local

test: ## the full gate, about 12 minutes; SUITE=<names> runs only those suites, which never replaces the gate
	env -u ELECTRON_RUN_AS_NODE bun run test $(SUITE)

package: ## build, then make the app folder release/desktop/webstudio-<version>-linux-x64 and its .tar.gz
	bun run app:package

report: ## measure the packaged app's memory and start times against the limits; RUNS=<n>, JSON=<file>. Close every other Webstudio first
	@test -x $(PACKAGE)/AppRun || { echo "report: there is no packaged app; run 'make package' first"; exit 2; }
	bun scripts/reports/resourceReport.mts --app=$(PACKAGE) $(if $(RUNS),--runs=$(RUNS)) $(if $(JSON),--json=$(JSON))

install: package ## install the desktop app with its 'webstudio' command, and the server as the systemd user service 'webstudio', with the package's own install.sh
	WEBSTUDIO_HOME=$(WEBSTUDIO_HOME) WEBSTUDIO_BIN=$(WEBSTUDIO_BIN) SYSTEMD_USER=$(SYSTEMD_USER) $(PACKAGE)/install.sh

link: ## print a link that signs one more browser on this machine in to the running Webstudio; each works once, and that browser stays signed in
	@$(WEBSTUDIO_BIN)/webstudio connect

uninstall: ## stop and remove the service, the menu entry, the link handler and the 'webstudio' command; the app folder, the settings and the projects stay
	WEBSTUDIO_HOME=$(WEBSTUDIO_HOME) WEBSTUDIO_BIN=$(WEBSTUDIO_BIN) SYSTEMD_USER=$(SYSTEMD_USER) sh deploy/uninstall.sh
