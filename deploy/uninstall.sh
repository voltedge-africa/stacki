#!/bin/sh
# Takes away what install.sh put in place: the service, the menu entry, the link handler and the 'stacki' command.
#
#   ./uninstall.sh [--all]
#
# The app folder stays unless --all is given. Settings and projects always stay: they are in ~/.config/Stacki.
set -eu

home=${STACKI_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/stacki}
bin=${STACKI_BIN:-$HOME/.local/bin}
units=${SYSTEMD_USER:-${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user}
all=no
for argument in "$@"; do
  case $argument in
    --all) all=yes ;;
    *) echo "uninstall: unknown option $argument. Usage: ./uninstall.sh [--all]" >&2; exit 2 ;;
  esac
done

if systemctl --user show-environment >/dev/null 2>&1; then
  systemctl --user disable --now stacki 2>/dev/null || true
  rm -f "$units/stacki.service"
  systemctl --user daemon-reload
fi
if [ -x "$bin/stacki" ]; then
  "$bin/stacki" --remove-integration || true
  rm -f "$bin/stacki"
fi
if [ "$all" = yes ]; then
  # Only a folder that is Stacki's: the variable may name anything.
  if [ -f "$home/app.json" ] && [ -f "$home/launcher/launcher.mjs" ]; then
    rm -rf "$home"
    echo "Stacki is removed, with its app folder $home. Your settings and projects are untouched."
  else
    echo "uninstall: $home is not a Stacki app folder, so it is left as it is" >&2
    exit 1
  fi
else
  echo "Stacki is removed. Its app folder $home stays (./uninstall.sh --all removes it), and so do your settings and projects."
fi
