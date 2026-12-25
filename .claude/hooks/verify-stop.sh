#!/usr/bin/env bash
set -euo pipefail

INPUT="$(cat)"
ACTIVE="$(printf '%s' "$INPUT" | jq -r '.stop_hook_active // false')"
if [ "$ACTIVE" = "true" ]; then
  exit 0
fi

# Skip before package.json exists during initial scaffolding
if [ ! -f "$CLAUDE_PROJECT_DIR/package.json" ]; then
  exit 0
fi

cd "$CLAUDE_PROJECT_DIR"
if ! pnpm -s typecheck 2>&1; then
  echo "Typecheck failed. Fix all TypeScript errors before finishing." >&2
  exit 2
fi

if ! pnpm -s test 2>&1; then
  echo "Unit tests failed. Fix failing tests before finishing." >&2
  exit 2
fi

exit 0
