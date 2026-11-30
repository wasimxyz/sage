#!/bin/sh
# Put the Developer ID certificate in a temporary keychain on a release runner,
# and write the notary key beside it. release.yml runs this after `make
# package`, so no npm install script runs while the key is on the runner.
#
# Reads MACOS_CERTIFICATE_P12 (the .p12, as base64), MACOS_CERTIFICATE_PASSWORD,
# and NOTARY_API_KEY (the .p8, as base64). Adds SAGE_SIGN_IDENTITY,
# SAGE_NOTARY_KEY, and SAGE_SIGNING_KEYCHAIN to $GITHUB_ENV for later steps.
set -eu

: "${RUNNER_TEMP:?run this on a GitHub Actions runner}"
: "${GITHUB_ENV:?run this on a GitHub Actions runner}"

if [ -z "${MACOS_CERTIFICATE_P12:-}" ] || [ -z "${MACOS_CERTIFICATE_PASSWORD:-}" ] || [ -z "${NOTARY_API_KEY:-}" ]; then
  echo "import-signing-certificate: set MACOS_CERTIFICATE_P12, MACOS_CERTIFICATE_PASSWORD, and NOTARY_API_KEY" >&2
  exit 1
fi

umask 077
keychain="$RUNNER_TEMP/sage-signing.keychain-db"
p12="$RUNNER_TEMP/sage-signing.p12"
key="$RUNNER_TEMP/sage-notary.p8"
trap 'rm -f "$p12"' EXIT

printf '%s' "$MACOS_CERTIFICATE_P12" | base64 --decode >"$p12"
printf '%s' "$NOTARY_API_KEY" | base64 --decode >"$key"

# A random password the job never prints. The keychain lives only as long as
# the runner, and the last workflow step deletes it.
password="$(openssl rand -hex 32)"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"

# -T lets codesign use the key, and -x stops anything exporting it again.
# codesign also needs "apple:" in the key's partition list.
security import "$p12" -k "$keychain" -f pkcs12 -P "$MACOS_CERTIFICATE_PASSWORD" -T /usr/bin/codesign -x
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null

# Search this keychain first, then the ones the runner already had.
security list-keychains -d user | xargs security list-keychains -d user -s "$keychain"

identity="$(security find-identity -v -p codesigning "$keychain" |
  awk '/"Developer ID Application: / { print $2; exit }')"
if [ -z "$identity" ]; then
  echo "import-signing-certificate: the certificate is not a Developer ID Application certificate" >&2
  exit 1
fi

{
  echo "SAGE_SIGN_IDENTITY=$identity"
  echo "SAGE_NOTARY_KEY=$key"
  echo "SAGE_SIGNING_KEYCHAIN=$keychain"
} >>"$GITHUB_ENV"
echo "Imported Developer ID identity $identity"
