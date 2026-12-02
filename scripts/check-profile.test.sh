#!/bin/sh
# check-profile.sh refuses a provisioning profile that would stop Sage from
# opening, and an app that doesn't match its profile. Each case writes a
# fixture profile as a plain property list. A stub security decodes it by
# copying it and reports its signers, and a stub codesign hands back a fixture
# certificate and entitlements, so the test never reads the keychain or signs
# anything. The last cases give the real security the committed Sage Local
# profile, and a copy with one byte changed. It needs PlistBuddy and BSD date,
# so it skips outside macOS.
set -eu

if [ "$(uname -s)" != Darwin ]; then
  echo "check-profile.test.sh: skipped, it needs macOS"
  exit 0
fi

root=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd)
script="$root/scripts/check-profile.sh"

fail() {
  echo "$1" >&2
  exit 1
}

work=$(mktemp -d "${TMPDIR:-/tmp}/sage-check-profile-test.XXXXXX")
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT

stubs="$work/stubs"
mkdir -p "$stubs"
cat >"$stubs/security" <<'EOF'
#!/bin/sh
# The fixture profiles are plain property lists, so decoding one copies it.
# Asked for the signers, it reports the ones in STUB_SIGNERS, STUB_SIGNER, and
# STUB_STATUS, in the form security prints.
if [ "$1 $2 $3 $4 $5 $6" = "cms -D -h 0 -n -i" ]; then
  printf 'SMIME: \tlevel=0.2; type=signedData; nsigners=%s; \n' "$STUB_SIGNERS"
  printf '\t\tsigner0.id="%s"; signer0.status=%s; \n' "$STUB_SIGNER" "$STUB_STATUS"
  printf '\tlevel=0.1; type=data; \n'
  exit 0
fi
if [ "$1 $2 $3 $5" != "cms -D -i -o" ]; then
  echo "security stub: unexpected $*" >&2
  exit 1
fi
cp "$4" "$6"
EOF
cat >"$stubs/codesign" <<'EOF'
#!/bin/sh
case "$1 $2" in
  "-d --extract-certificates="*) printf '%s' "$STUB_CERT" >"${2#--extract-certificates=}0" ;;
  "-d --entitlements") cp "$STUB_ENTITLEMENTS" "$3" ;;
  *)
    echo "codesign stub: unexpected $*" >&2
    exit 1
    ;;
esac
EOF
chmod +x "$stubs/security" "$stubs/codesign"

id=com.example.sage-test
leaf="test leaf certificate"

# The profile's fields. Each case changes some, and reset puts them back.
reset() {
  p_team=TESTTEAM00
  p_app_id="TESTTEAM00.$id"
  p_entitlement_team=TESTTEAM00
  p_group="TESTTEAM00.*"
  p_platform=OSX
  p_all_devices="<key>ProvisionsAllDevices</key><true/>"
  p_extra=""
  p_expires=$(date -u -v+18y +%Y-%m-%dT%H:%M:%SZ)
  p_cert=$(printf '%s' "$leaf" | base64)
  p_signers=1
  p_signer="Mac OS X Provisioning Profile Signing"
  p_status=GoodSignature
}

write_profile() {
  cat >"$1" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Platform</key><array><string>$p_platform</string></array>
  <key>DeveloperCertificates</key><array><data>$p_cert</data></array>
  <key>Entitlements</key>
  <dict>
    <key>com.apple.application-identifier</key><string>$p_app_id</string>
    <key>keychain-access-groups</key><array><string>$p_group</string></array>
    <key>com.apple.developer.team-identifier</key><string>$p_entitlement_team</string>
    $p_extra
  </dict>
  <key>ExpirationDate</key><date>$p_expires</date>
  $p_all_devices
  <key>TeamIdentifier</key><array><string>$p_team</string></array>
</dict>
</plist>
EOF
}

# What a Sage app signed for this profile claims. Each app case changes some,
# and reset_app puts them back.
reset_app() {
  a_group="<string>TESTTEAM00.$id</string>"
  a_mic="<key>com.apple.security.device.audio-input</key><true/>"
  a_extra=""
  a_cert="$leaf"
}

write_entitlements() {
  cat >"$work/entitlements.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  $a_mic
  <key>com.apple.application-identifier</key><string>TESTTEAM00.$id</string>
  <key>com.apple.developer.team-identifier</key><string>TESTTEAM00</string>
  <key>keychain-access-groups</key><array>$a_group</array>
  $a_extra
</dict>
</plist>
EOF
}

# Run check-profile.sh on the profile written from the current fields, with
# the arguments after it.
check() {
  write_profile "$work/profile"
  PATH="$stubs:$PATH" STUB_CERT="$a_cert" STUB_ENTITLEMENTS="$work/entitlements.plist" \
    STUB_SIGNERS="$p_signers" STUB_SIGNER="$p_signer" STUB_STATUS="$p_status" \
    sh "$script" "$work/profile" "$@" >"$work/out" 2>"$work/err"
}

expect_pass() {
  check "$@" || fail "$name: expected success, got: $(cat "$work/err")"
}

# The message check-profile.sh gives is $1, and the rest are its arguments.
expect_refused() {
  message=$1
  shift
  if check "$@"; then
    fail "$name: expected check-profile.sh to refuse it"
  fi
  grep -qF "$message" "$work/err" || fail "$name: expected \"$message\", got: $(cat "$work/err")"
}

reset
reset_app

name="a Developer ID profile for the app"
expect_pass "$id"
grep -qF "allows TESTTEAM00.$id until" "$work/out" || fail "$name: expected the expiry, got: $(cat "$work/out")"

name="a profile changed after Apple signed it"
p_status=DigestMismatch
expect_refused "has a bad signature (DigestMismatch)" "$id"
reset

name="a profile signed by a certificate macOS doesn't trust"
p_status=SigningCertNotTrusted
expect_refused "has a bad signature (SigningCertNotTrusted)" "$id"
reset

name="a profile someone other than Apple signed"
p_signer="Sage Test Signing"
expect_refused "is signed by 'Sage Test Signing', not Apple" "$id"
reset

name="a profile with two signers"
p_signers=2
expect_refused "has 2 signers, not one" "$id"
reset

name="another bundle id"
expect_refused "is for 'TESTTEAM00.$id', not TESTTEAM00.com.example.other" com.example.other

name="another team"
p_team=OTHERTEAM1
expect_refused "is for 'TESTTEAM00.$id', not OTHERTEAM1.$id" "$id"
reset

name="another team in the entitlements"
p_entitlement_team=OTHERTEAM1
expect_refused "names a team other than TESTTEAM00 in its entitlements" "$id"
reset

name="no Keychain access group for the team"
p_group="OTHERTEAM1.*"
expect_refused "doesn't allow the Keychain access group TESTTEAM00.$id" "$id"
reset

name="the app's own Keychain access group"
p_group="TESTTEAM00.$id"
expect_pass "$id"
reset

name="a development profile"
p_all_devices="<key>ProvisionedDevices</key><array><string>00008103-TEST</string></array>"
p_extra="<key>get-task-allow</key><true/>"
expect_refused "is not a Developer ID profile, because it doesn't work on every Mac" "$id"
reset

name="a profile that allows debugging"
p_extra="<key>get-task-allow</key><true/>"
expect_refused "allows debugging (get-task-allow)" "$id"
reset

name="an iOS profile"
p_platform=iOS
expect_refused "is not for macOS" "$id"
reset

name="a profile that expires in four years"
p_expires=$(date -u -v+4y +%Y-%m-%dT%H:%M:%SZ)
expect_refused "in under five years" "$id"
reset

# The app cases.
app="$work/Sage Test.app"
mkdir -p "$app/Contents"
write_profile "$app/Contents/embedded.provisionprofile"
write_entitlements

name="an app signed for its profile"
expect_pass "$id" "$app"
grep -qF "carries $work/profile" "$work/out" || fail "$name: expected success to be named, got: $(cat "$work/out")"

name="an app with no profile"
rm "$app/Contents/embedded.provisionprofile"
expect_refused "has no embedded.provisionprofile" "$id" "$app"

name="an app with another profile"
p_expires=$(date -u -v+17y +%Y-%m-%dT%H:%M:%SZ)
write_profile "$app/Contents/embedded.provisionprofile"
reset
expect_refused "carries a different profile" "$id" "$app"
write_profile "$app/Contents/embedded.provisionprofile"

name="an app signed by a certificate the profile doesn't list"
a_cert="another certificate"
expect_refused "is signed with a certificate that $work/profile doesn't list" "$id" "$app"
reset_app

name="an app without the microphone"
a_mic=""
write_entitlements
expect_refused "doesn't claim com.apple.security.device.audio-input" "$id" "$app"
reset_app

name="an app with the profile's wildcard"
a_group="<string>TESTTEAM00.*</string>"
write_entitlements
expect_refused "must claim exactly one Keychain access group" "$id" "$app"
reset_app

name="an app with a second Keychain access group"
a_group="<string>TESTTEAM00.$id</string><string>TESTTEAM00.com.example.other</string>"
write_entitlements
expect_refused "must claim exactly one Keychain access group" "$id" "$app"
reset_app

name="an app with an extra entitlement"
a_extra="<key>com.apple.security.cs.disable-library-validation</key><true/>"
write_entitlements
expect_refused "claims 5 entitlements, not 4" "$id" "$app"
reset_app

# sign-app.sh signs a scratch file first, to learn which certificate its
# identity uses before it signs the app.
signed="$work/signed-file"
printf 'sage\n' >"$signed"

name="a file signed by a certificate the profile lists"
expect_pass "$id" --signer "$signed"
grep -qF "$signed is signed by a certificate $work/profile lists" "$work/out" ||
  fail "$name: expected success to be named, got: $(cat "$work/out")"

name="a file signed by a certificate the profile doesn't list"
a_cert="another certificate"
expect_refused "$signed is signed with a certificate that $work/profile doesn't list" "$id" --signer "$signed"
reset_app

# The committed profiles, read by the real security command.
real="$root/scripts/profiles/com.wasimxyz.sage-local.provisionprofile"

name="the committed Sage Local profile"
sh "$script" "$real" com.wasimxyz.sage-local >"$work/out" 2>"$work/err" ||
  fail "$name: expected success, got: $(cat "$work/err")"

# One letter of a key name changes, so the profile still decodes and every
# other check still passes.
name="the committed Sage Local profile with one byte changed"
changed="$work/changed.provisionprofile"
cp "$real" "$changed"
offset=$(LC_ALL=C grep -abo '<key>AppIDName</key>' "$changed" | head -n 1 | cut -d : -f 1)
[ -n "$offset" ] || fail "$name: $real has no AppIDName key"
printf 'X' | dd of="$changed" bs=1 seek=$((offset + 5)) conv=notrunc 2>/dev/null
cmp -s "$real" "$changed" && fail "$name: the copy didn't change"
if sh "$script" "$changed" com.wasimxyz.sage-local >"$work/out" 2>"$work/err"; then
  fail "$name: expected check-profile.sh to refuse it"
fi
grep -qF "has a bad signature (DigestMismatch)" "$work/err" ||
  fail "$name: expected \"has a bad signature (DigestMismatch)\", got: $(cat "$work/err")"

echo "check-profile.test.sh: all cases passed"
