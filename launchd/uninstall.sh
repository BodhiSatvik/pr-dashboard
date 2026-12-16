#!/bin/bash
# Stops the dashboard's launchd agent and deletes its plist. Keeps the log; its path is printed.
# Usage: launchd/uninstall.sh. Needs no sudo.
set -euo pipefail

LABEL=local.pr-dashboard
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null; then
  echo "Stopped $LABEL."
else
  echo "$LABEL was not running."
fi
if [ -f "$PLIST" ]; then
  rm "$PLIST"
  echo "Deleted $PLIST."
fi
echo "The log is still at $HOME/Library/Logs/pr-dashboard.log; delete it if you want."
