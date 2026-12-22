#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v npm >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; then
  echo "Install Node.js 24 with npm from https://nodejs.org/ and try again." >&2
  exit 1
fi
exec npm start -- --open
