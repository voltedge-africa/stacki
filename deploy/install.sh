#!/bin/sh
# Installs this folder's Stacki for the person who runs it: the app, the 'stacki' command, the menu entry that opens
# stacki:// links, and the server as the systemd user service 'stacki'. Nothing needs an administrator.
#
#   ./install.sh [--no-service]
#
# STACKI_HOME, STACKI_BIN and SYSTEMD_USER say where, when the usual places are not wanted. Running it again installs
# over what is there. Settings and projects are not touched: they are in ~/.config/Stacki (stacki settings).
set -eu

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
home=${STACKI_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/stacki}
bin=${STACKI_BIN:-$HOME/.local/bin}
units=${SYSTEMD_USER:-${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user}
service=yes
for argument in "$@"; do
  case $argument in
    --no-service) service=no ;;
    *) echo "install: unknown option $argument. Usage: ./install.sh [--no-service]" >&2; exit 2 ;;
  esac
done

if [ ! -f "$here/app.json" ] || [ ! -x "$here/runtime/node" ]; then
  echo "install: $here is not a Stacki app folder" >&2
  exit 1
fi
# A machine with no systemd for its users gets the app and the command, and is told so.
if [ "$service" = yes ] && ! systemctl --user show-environment >/dev/null 2>&1; then
  echo "install: this session has no systemd user services, so the server is not installed as one"
  service=no
fi
if [ "$service" = yes ]; then
  systemctl --user stop stacki 2>/dev/null || true
fi

if [ "$here" != "$home" ]; then
  # Copied whole beside the old one and then put in its place, so a copy that fails leaves the old one working.
  mkdir -p "$(dirname -- "$home")"
  rm -rf "$home.new"
  cp -a "$here" "$home.new"
  if [ -e "$home" ]; then
    rm -rf "$home.old"
    mv "$home" "$home.old"
  fi
  mv "$home.new" "$home"
  rm -rf "$home.old"
fi

mkdir -p "$bin"
# The launcher finds the app in the folder it is in, so the command needs to name nothing else.
printf '#!/bin/sh\nexec "%s/runtime/node" "%s/launcher/launcher.mjs" "$@"\n' "$home" "$home" > "$bin/stacki"
chmod 0755 "$bin/stacki"
"$bin/stacki" --integrate

if [ "$service" = yes ]; then
  mkdir -p "$units"
  sed -e "s|@STACKI_HOME@|$home|g" "$home/stacki.service" > "$units/stacki.service"
  systemctl --user daemon-reload
  systemctl --user enable stacki
  systemctl --user restart stacki
fi

"$bin/stacki" settings
echo "Stacki is installed in $home."
echo "  desktop app: stacki [project]     sign a browser in: stacki connect"
if [ "$service" = yes ]; then
  echo "  the server:  systemctl --user status stacki     its log: journalctl --user -u stacki"
fi
case ":$PATH:" in
  *":$bin:"*) ;;
  *) echo "  $bin is not on your PATH: add it, or run $bin/stacki" ;;
esac
