#!/bin/bash
# Installs the dashboard as a per-user launchd agent: it starts when you log in and restarts if it crashes.
# Usage: launchd/install.sh [--provider=github|fixture] [--port=7353]
# Writes ~/Library/LaunchAgents/local.pr-dashboard.plist and logs to ~/Library/Logs/pr-dashboard.log.
# Undo with launchd/uninstall.sh. Needs no sudo.
set -euo pipefail

LABEL=local.pr-dashboard
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PROVIDER=github
PORT=7353
for arg in "$@"; do
  case "$arg" in
    --provider=*) PROVIDER="${arg#*=}" ;;
    --port=*) PORT="${arg#*=}" ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done
case "$PROVIDER" in github|fixture) ;; *) echo "--provider must be github or fixture" >&2; exit 2 ;; esac
if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1024 || PORT > 65535 )); then
  echo "--port must be a number from 1024 to 65535" >&2; exit 2
fi

NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then echo "node is not on your PATH" >&2; exit 1; fi
if ! "$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
  echo "Warning: $("$NODE" -v) is older than Node 24, which this project targets" >&2
fi

AGENTS="$HOME/Library/LaunchAgents"
PLIST="$AGENTS/$LABEL.plist"
LOG="$HOME/Library/Logs/pr-dashboard.log"
mkdir -p "$AGENTS" "$HOME/Library/Logs"

# plutil writes each value as a proper plist string, so paths with spaces, & or < cannot break the XML.
# ProgramArguments is replaced whole (plutil -replace on an array index inserts instead of replacing);
# node builds the JSON so quotes or backslashes in a path stay intact.
cp "$REPO/launchd/pr-dashboard.plist.template" "$PLIST"
set_string() { /usr/bin/plutil -replace "$1" -string "$2" "$PLIST"; }
ARGS_JSON="$("$NODE" -e 'console.log(JSON.stringify(process.argv.slice(1)))' "$NODE" "$REPO/server.js" "--provider=$PROVIDER" "--port=$PORT")"
/usr/bin/plutil -replace ProgramArguments -json "$ARGS_JSON" "$PLIST"
set_string WorkingDirectory "$REPO"
set_string StandardOutPath "$LOG"
set_string StandardErrorPath "$LOG"
if grep -q '__[A-Z_]*__' "$PLIST"; then echo "A placeholder was not filled in $PLIST" >&2; exit 1; fi
/usr/bin/plutil -lint "$PLIST" >/dev/null

# Reinstalling replaces a running copy.
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo "Installed $LABEL (node: $NODE, provider: $PROVIDER)."
echo "Open http://127.0.0.1:$PORT/  Log: $LOG"
echo "Remove it with: $REPO/launchd/uninstall.sh"
