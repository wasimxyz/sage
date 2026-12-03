#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
agent="$root/agent"

if [ ! -d "$agent/node_modules/@vercel/blob" ]; then
  npm --prefix "$agent" install
fi

# The script loads agent/.env, then agent/.env.local, for the Blob token.
node --experimental-strip-types "$agent/scripts/download-eval-reports.ts"
