#!/bin/sh
# Check a Developer ID provisioning profile, and the app it goes in. Usage:
#   check-profile.sh PROFILE BUNDLE_ID [APP]
#   check-profile.sh PROFILE BUNDLE_ID --signer FILE
#
# The profile allows Sage's Keychain entitlements. macOS checks it when the app
# is installed and at every launch, and won't open an app whose profile has
# expired, was changed, or doesn't allow an entitlement the app claims. The
# updater can't fix any of these, so this script refuses a profile that:
# - Apple didn't sign, or that changed after Apple signed it;
# - isn't for exactly TEAM.BUNDLE_ID, or names its team two ways;
# - doesn't allow the app's Keychain access group;
# - isn't a Developer ID profile for macOS, which works on every Mac;
# - expires in under five years.
#
# With an app, it also checks that the app carries this exact profile, that the
# certificate that signed the app is one the profile lists, and that the app
# claims only the entitlements in entitlements/sage.plist plus the three that
# the profile allows. With --signer in place of an app, the one other check is
# that a certificate the profile lists signed FILE.
set -eu

root="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
profile="${1:-}"
bundle_id="${2:-}"
app=""
signer=""
case "${3:-}" in
  --signer) signer="${4:-}" ;;
  *) app="${3:-}" ;;
esac

fail() {
  echo "check-profile: $1" >&2
  exit 1
}

[ -f "$profile" ] || fail "no provisioning profile at '$profile'"
[ -n "$bundle_id" ] || fail "no bundle id given"
if [ "${3:-}" = --signer ] && [ ! -f "$signer" ]; then
  fail "no signed file at '$signer'"
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/sage-profile.XXXXXX")"
trap 'rm -rf "$work"' EXIT
plist="$work/profile.plist"

# A profile is a message Apple signs, around a property list. Unpacking it
# doesn't check that signature, so ask security for the signer too. A good
# signature means the profile is unchanged and that macOS trusts the
# certificate that signed it.
security cms -D -h 0 -n -i "$profile" >"$work/signers" 2>"$work/err" ||
  fail "could not read the signature on $profile: $(cat "$work/err")"
signers="$(sed -n 's/.*nsigners=\([0-9]*\);.*/\1/p' "$work/signers")"
signed_by="$(sed -n 's/.*signer0\.id="\([^"]*\)";.*/\1/p' "$work/signers")"
status="$(sed -n 's/.*signer0\.status=\([A-Za-z]*\);.*/\1/p' "$work/signers")"
[ "$signers" = 1 ] || fail "$profile has ${signers:-no} signers, not one"
[ "$signed_by" = "Mac OS X Provisioning Profile Signing" ] ||
  fail "$profile is signed by '$signed_by', not Apple"
[ "$status" = GoodSignature ] ||
  fail "$profile has a bad signature (${status:-none}). It changed after Apple signed it, or Apple didn't sign it."

security cms -D -i "$profile" -o "$plist" 2>"$work/err" ||
  fail "could not read $profile: $(cat "$work/err")"

# One value from a property list, or nothing. PlistBuddy separates keys with
# colons, because entitlement names have dots in them.
value() {
  /usr/libexec/PlistBuddy -c "Print :$2" "$1" 2>/dev/null || true
}

has() {
  /usr/libexec/PlistBuddy -c "Print :$2" "$1" >/dev/null 2>&1
}

team="$(value "$plist" TeamIdentifier:0)"
case "$team" in
  "" | *[!A-Z0-9]*) fail "$profile has no team ID" ;;
esac
app_id="$(value "$plist" Entitlements:com.apple.application-identifier)"
[ "$app_id" = "$team.$bundle_id" ] ||
  fail "$profile is for '$app_id', not $team.$bundle_id"
[ "$(value "$plist" Entitlements:com.apple.developer.team-identifier)" = "$team" ] ||
  fail "$profile names a team other than $team in its entitlements"

# The app claims TEAM.BUNDLE_ID, which the profile allows as itself or with
# the team's wildcard.
allowed=false
i=0
while has "$plist" "Entitlements:keychain-access-groups:$i"; do
  case "$(value "$plist" "Entitlements:keychain-access-groups:$i")" in
    "$team.*" | "$team.$bundle_id") allowed=true ;;
  esac
  i=$((i + 1))
done
[ "$allowed" = true ] ||
  fail "$profile doesn't allow the Keychain access group $team.$bundle_id"

# A Developer ID profile works on every Mac. A development profile lists its
# devices and allows debugging, which notarization refuses.
[ "$(value "$plist" ProvisionsAllDevices)" = true ] ||
  fail "$profile is not a Developer ID profile, because it doesn't work on every Mac"
if has "$plist" ProvisionedDevices; then
  fail "$profile lists devices, so it is a development profile"
fi
if has "$plist" Entitlements:get-task-allow; then
  fail "$profile allows debugging (get-task-allow), which notarization refuses"
fi
[ "$(value "$plist" Platform:0)" = OSX ] || fail "$profile is not for macOS"

# Dates in this form sort as text.
expires="$(plutil -extract ExpirationDate raw "$plist" 2>/dev/null || true)"
[ -n "$expires" ] || fail "$profile has no expiration date"
limit="$(date -u -v+5y +%Y-%m-%dT%H:%M:%SZ)"
[ "$(printf '%s\n%s\n' "$limit" "$expires" | LC_ALL=C sort | head -n 1)" = "$limit" ] ||
  fail "$profile expires $expires, in under five years. Installed copies stop opening when it does, so it needs replacing now."

# Fail unless a certificate the profile lists signed $1. codesign writes the
# certificates as cert0, cert1, and so on, and cert0 is the one that signed.
check_signed_by_listed() {
  codesign -d --extract-certificates="$work/cert" "$1" 2>"$work/err" ||
    fail "could not read the certificates that signed $1: $(cat "$work/err")"
  [ -f "$work/cert0" ] || fail "$1 is not signed with a certificate"
  leaf="$(shasum -a 256 <"$work/cert0" | cut -d ' ' -f 1)"
  listed=false
  count="$(plutil -extract DeveloperCertificates raw "$plist" 2>/dev/null || echo 0)"
  i=0
  while [ "$i" -lt "$count" ]; do
    sum="$(plutil -extract "DeveloperCertificates.$i" raw "$plist" | base64 -D | shasum -a 256 | cut -d ' ' -f 1)"
    if [ "$sum" = "$leaf" ]; then
      listed=true
    fi
    i=$((i + 1))
  done
  [ "$listed" = true ] ||
    fail "$1 is signed with a certificate that $profile doesn't list, so macOS won't open an app it signs"
}

if [ -n "$signer" ]; then
  check_signed_by_listed "$signer"
  echo "check-profile: $signer is signed by a certificate $profile lists"
  exit 0
fi

if [ -z "$app" ]; then
  echo "check-profile: $profile allows $team.$bundle_id until $expires"
  exit 0
fi

[ -d "$app" ] || fail "no .app bundle at '$app'"

embedded="$app/Contents/embedded.provisionprofile"
[ -f "$embedded" ] || fail "$app has no embedded.provisionprofile"
cmp -s "$profile" "$embedded" || fail "$app carries a different profile than $profile"

check_signed_by_listed "$app"

# The app's entitlements never use a wildcard. Any entitlement the profile
# doesn't allow stops the app from opening.
entitlements="$work/entitlements.plist"
codesign -d --entitlements "$entitlements" --xml "$app" 2>"$work/err" ||
  fail "could not read the entitlements of $app: $(cat "$work/err")"
base="$root/scripts/entitlements/sage.plist"
expected=3
for key in $(sed -n 's/.*<key>\([^<]*\)<\/key>.*/\1/p' "$base"); do
  [ "$(value "$entitlements" "$key")" = true ] || fail "$app doesn't claim $key"
  expected=$((expected + 1))
done
[ "$(value "$entitlements" com.apple.application-identifier)" = "$team.$bundle_id" ] ||
  fail "$app doesn't claim the application identifier $team.$bundle_id"
[ "$(value "$entitlements" com.apple.developer.team-identifier)" = "$team" ] ||
  fail "$app doesn't claim the team $team"
[ "$(value "$entitlements" keychain-access-groups:0)" = "$team.$bundle_id" ] &&
  ! has "$entitlements" keychain-access-groups:1 ||
  fail "$app must claim exactly one Keychain access group, $team.$bundle_id"
claimed="$(grep -o '<key>[^<]*</key>' "$entitlements" | wc -l | tr -d ' ')"
[ "$claimed" = "$expected" ] ||
  fail "$app claims $claimed entitlements, not $expected"

echo "check-profile: $app carries $profile and is signed by a certificate it lists"
