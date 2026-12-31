#!/bin/sh
# Xcode build phase: stops a Release build whose JavaScript config is not ready.
set -e
case "$CONFIGURATION" in
  *Debug*) exit 0 ;;
esac

# Xcode has no login shell, so node is found the same way as when bundling.
cd "$PROJECT_DIR"
[ -f .xcode.env ] && . ./.xcode.env
[ -f .xcode.env.local ] && . ./.xcode.env.local
"${NODE_BINARY:-node}" ../scripts/check-release-config.js
