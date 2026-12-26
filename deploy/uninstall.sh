#!/bin/sh
# Takes away what install.sh put in place: the service, the menu entry, the link handler and the 'webstudio' command.
#
#   ./uninstall.sh [--all]
#
# The app folder stays unless --all is given. Settings and projects always stay: they are in ~/.config/Webstudio.
set -eu

home=${WEBSTUDIO_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/webstudio}
bin=${WEBSTUDIO_BIN:-$HOME/.local/bin}
units=${SYSTEMD_USER:-${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user}
all=no
for argument in "$@"; do
  case $argument in
    --all) all=yes ;;
    *) echo "uninstall: unknown option $argument. Usage: ./uninstall.sh [--all]" >&2; exit 2 ;;
  esac
done

if systemctl --user show-environment >/dev/null 2>&1; then
  systemctl --user disable --now webstudio 2>/dev/null || true
  rm -f "$units/webstudio.service"
  systemctl --user daemon-reload
fi
if [ -x "$bin/webstudio" ]; then
  "$bin/webstudio" --remove-integration || true
  rm -f "$bin/webstudio"
fi
if [ "$all" = yes ]; then
  # Only a folder that is Webstudio's: the variable may name anything.
  if [ -f "$home/app.json" ] && [ -f "$home/launcher/launcher.mjs" ]; then
    rm -rf "$home"
    echo "Webstudio is removed, with its app folder $home. Your settings and projects are untouched."
  else
    echo "uninstall: $home is not a Webstudio app folder, so it is left as it is" >&2
    exit 1
  fi
else
  echo "Webstudio is removed. Its app folder $home stays (./uninstall.sh --all removes it), and so do your settings and projects."
fi
