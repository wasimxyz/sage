#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
agent="$root/agent"

if [ ! -t 0 ]; then
  echo "Skipping Vercel Blob upload (stdin is not a terminal). Run make eval-upload from a terminal to upload later."
  exit 0
fi

if [ ! -d "$agent/node_modules/@vercel/blob" ]; then
  npm --prefix "$agent" install
fi

# The script loads agent/.env, then agent/.env.local, for the Blob token. It
# checks what Blob already has, then asks before it uploads anything.
node --experimental-strip-types "$agent/scripts/upload-eval-reports.ts"
