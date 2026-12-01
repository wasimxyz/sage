#!/bin/sh
# Check a signed release before it is published: Gatekeeper accepts the app and
# the DMG as notarized, the update ZIP holds a stapled app, the app passes the
# same signature check the updater runs on a download, and both apps carry the
# checkout's provisioning profile. Usage:
#   check-signed-app.sh [Sage.app]
#
# The DMG and the ZIP are found next to the app by version. Without
# SAGE_SIGN_IDENTITY the build is ad hoc, and this script skips.
set -eu

root="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
app="${1:-$root/zig-out/package/Sage.app}"

if [ -z "${SAGE_SIGN_IDENTITY:-}" ]; then
  echo "check-signed-app: skipped, because SAGE_SIGN_IDENTITY is not set"
  exit 0
fi

if [ ! -d "$app" ]; then
  echo "check-signed-app: no .app bundle at '$app'" >&2
  exit 1
fi

dir="$(dirname "$app")"
version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
bundle_id="$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")"
dmg="$dir/Sage-$version-macos.dmg"
zip="$dir/Sage-$version-macos-update.zip"

fail() {
  echo "check-signed-app: $1" >&2
  exit 1
}

[ -f "$dmg" ] || fail "no DMG at $dmg"
[ -f "$zip" ] || fail "no update ZIP at $zip"

assessment="$(spctl --assess -vvv --type exec "$app" 2>&1 || true)"
echo "$assessment"
case "$assessment" in
  *"source=Notarized Developer ID"*) ;;
  *) fail "Gatekeeper does not accept $app as notarized." ;;
esac
assessment="$(spctl --assess -vvv --type open --context context:primary-signature "$dmg" 2>&1 || true)"
echo "$assessment"
case "$assessment" in
  *"source=Notarized Developer ID"*) ;;
  *) fail "Gatekeeper does not accept $dmg as notarized." ;;
esac
xcrun stapler validate "$app"
xcrun stapler validate "$dmg"

# Installed copies download the ZIP, so the app in it must carry its ticket.
work="$(mktemp -d "${TMPDIR:-/tmp}/sage-check.XXXXXX")"
trap 'rm -rf "$work"' EXIT
ditto -x -k "$zip" "$work"
xcrun stapler validate "$work/$(basename "$app")"

# The updater accepts a download only when it matches this requirement, with
# the team of the installed copy. Every release must keep the same team.
team="$(codesign -dv "$app" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
case "$team" in
  "" | "not set") fail "$app has no team ID, so installed copies could not check its updates." ;;
esac
codesign --verify --deep --strict \
  -R="anchor apple generic and certificate leaf[subject.OU] = \"$team\" and identifier \"$bundle_id\"" \
  "$work/$(basename "$app")"

# Once Touch ID has moved a journal key to the data protection keychain, only a
# build with the profile can read it. So every release carries the profile,
# in the app and in the app the ZIP holds.
profile="$root/scripts/profiles/$bundle_id.provisionprofile"
[ -f "$profile" ] || fail "no provisioning profile at $profile, so installed copies could not read a journal key Touch ID has moved."
sh "$root/scripts/check-profile.sh" "$profile" "$bundle_id" "$app"
sh "$root/scripts/check-profile.sh" "$profile" "$bundle_id" "$work/$(basename "$app")"

echo "Checked $app, $dmg, and $zip: notarized, stapled, signed by team $team, and carrying $profile"
