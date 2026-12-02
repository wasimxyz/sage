#!/bin/sh
# sign-app.sh sorts every Mach-O file before it signs, in ad hoc builds too, so
# a program it does not know stops `make package-local` long before a release.
# A Developer ID build with a profile carries it and gets the Keychain
# entitlements, and any other build carries neither. Each case runs on a fake
# app with small programs built by cc, a stub codesign that only logs, and a
# stub security that reads plain fixture profiles, so the test never signs
# anything or opens the keychain. It needs macOS, so it skips elsewhere.
set -eu

if [ "$(uname -s)" != Darwin ]; then
  echo "sign-app.test.sh: skipped, it needs macOS"
  exit 0
fi

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
script="$root/scripts/sign-app.sh"

fail() {
  echo "$1" >&2
  exit 1
}

work=$(mktemp -d "${TMPDIR:-/tmp}/sage-sign-app-test.XXXXXX")
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT

stubs="$work/stubs"
log="$work/codesign.log"
profiles="$work/profiles"
signed_entitlements="$work/signed-entitlements.plist"
mkdir -p "$stubs" "$profiles"
# The stub keeps the entitlements the app was signed with, and hands them, a
# fixture certificate, and the team in STUB_TEAM to whatever reads a signature.
cat >"$stubs/codesign" <<'EOF'
#!/bin/sh
echo "codesign $*" >>"$STUB_CODESIGN_LOG"
case "$1 $2" in
  "-dv "*)
    echo "TeamIdentifier=$STUB_TEAM" >&2
    exit 0
    ;;
  "-d --extract-certificates="*)
    printf '%s' "$STUB_CERT" >"${2#--extract-certificates=}0"
    exit 0
    ;;
  "-d --entitlements")
    cp "$STUB_SIGNED_ENTITLEMENTS" "$3"
    exit 0
    ;;
esac
entitlements=""
previous=""
for arg do
  if [ "$previous" = --entitlements ]; then
    entitlements=$arg
  fi
  previous=$arg
done
case "$arg" in
  *.app)
    if [ -n "$entitlements" ]; then
      cp "$entitlements" "$STUB_SIGNED_ENTITLEMENTS"
    fi
    ;;
esac
EOF
cat >"$stubs/security" <<'EOF'
#!/bin/sh
# The fixture profiles are plain property lists, so decoding one copies it.
# Asked for the signers, it reports one good signature from Apple.
if [ "$1 $2 $3 $4 $5 $6" = "cms -D -h 0 -n -i" ]; then
  printf 'SMIME: \tlevel=0.2; type=signedData; nsigners=1; \n'
  printf '\t\tsigner0.id="Mac OS X Provisioning Profile Signing"; signer0.status=GoodSignature; \n'
  printf '\tlevel=0.1; type=data; \n'
  exit 0
fi
if [ "$1 $2 $3 $5" != "cms -D -i -o" ]; then
  echo "security stub: unexpected $*" >&2
  exit 1
fi
cp "$4" "$6"
EOF
chmod +x "$stubs/codesign" "$stubs/security"

leaf="test leaf certificate"

# A Developer ID profile for the fake app's bundle id, from team $1.
write_profile() {
  cat >"$profiles/com.example.sage-test.provisionprofile" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Platform</key><array><string>OSX</string></array>
  <key>DeveloperCertificates</key><array><data>$(printf '%s' "$leaf" | base64)</data></array>
  <key>Entitlements</key>
  <dict>
    <key>com.apple.application-identifier</key><string>$1.com.example.sage-test</string>
    <key>keychain-access-groups</key><array><string>$1.*</string></array>
    <key>com.apple.developer.team-identifier</key><string>$1</string>
  </dict>
  <key>ExpirationDate</key><date>$(date -u -v+18y +%Y-%m-%dT%H:%M:%SZ)</date>
  <key>ProvisionsAllDevices</key><true/>
  <key>TeamIdentifier</key><array><string>TESTTEAM00</string></array>
</dict>
</plist>
EOF
}

printf 'int main(void) { return 0; }\n' >"$work/program.c"
printf 'int sage_test(void) { return 0; }\n' >"$work/library.c"
cc -o "$work/program" "$work/program.c"
cc -dynamiclib -o "$work/library.dylib" "$work/library.c"

# A new app with the main program, Node, Ollama, and a library. The space in
# the name matches Sage Local's.
make_app() {
  app="$work/$1/Sage Test.app"
  contents="$app/Contents"
  mkdir -p "$contents/MacOS" "$contents/Frameworks" "$contents/Resources/node/bin" "$contents/Resources/ollama"
  cat >"$contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>Sage</string>
  <key>CFBundleIdentifier</key>
  <string>com.example.sage-test</string>
</dict>
</plist>
EOF
  cp "$work/program" "$contents/MacOS/Sage"
  cp "$work/program" "$contents/Resources/node/bin/node"
  cp "$work/program" "$contents/Resources/ollama/ollama"
  cp "$work/library.dylib" "$contents/Frameworks/libSageTest.dylib"
  printf 'not code\n' >"$contents/Resources/notes.txt"
}

# Run sign-app.sh with the stubs, an empty log, and the identity in $1. The
# certificate that signs is $2, or the one the profile lists, and its team is
# $3, or the profile's.
run() {
  : >"$log"
  rm -f "$signed_entitlements"
  PATH="$stubs:$PATH" STUB_CODESIGN_LOG="$log" SAGE_SIGN_IDENTITY="$1" \
    STUB_CERT="${2:-$leaf}" STUB_TEAM="${3:-TESTTEAM00}" \
    STUB_SIGNED_ENTITLEMENTS="$signed_entitlements" SAGE_PROFILE_DIR="$profiles" \
    sh "$script" "$app" >"$work/out" 2>"$work/err"
}

# The line number of the first codesign call in the log that matches $1.
log_line() {
  grep -nF -- "$1" "$log" | head -n 1 | cut -d : -f 1
}

entitlement() {
  /usr/libexec/PlistBuddy -c "Print :$1" "$signed_entitlements" 2>/dev/null || true
}

# An ad hoc build with only known code signs the app once, as before. It drops
# a profile an earlier build left, even with a profile for its bundle id.
make_app adhoc
write_profile TESTTEAM00
printf 'old profile\n' >"$app/Contents/embedded.provisionprofile"
run "" || fail "ad hoc: expected success, got: $(cat "$work/err")"
[ "$(cat "$log")" = "codesign --force --deep --sign - $app" ] ||
  fail "ad hoc: expected one ad hoc codesign of the app, got: $(cat "$log")"
[ ! -e "$app/Contents/embedded.provisionprofile" ] ||
  fail "ad hoc: expected the leftover profile to be removed"
rm "$profiles/com.example.sage-test.provisionprofile"

# An ad hoc build with a program Sage does not know stops before it signs.
make_app adhoc-unknown
mkdir -p "$app/Contents/Resources/tools"
cp "$work/program" "$app/Contents/Resources/tools/extra"
if run ""; then
  fail "ad hoc: expected an unknown program to stop the script"
fi
grep -q "Contents/Resources/tools/extra is a program Sage does not know how to sign" "$work/err" ||
  fail "ad hoc: expected the unknown program to be named, got: $(cat "$work/err")"
[ ! -s "$log" ] || fail "ad hoc: expected no codesign call, got: $(cat "$log")"

# So does a program in a subfolder of Ollama's.
make_app adhoc-ollama-subfolder
mkdir -p "$app/Contents/Resources/ollama/mlx_metal_v3"
cp "$work/program" "$app/Contents/Resources/ollama/mlx_metal_v3/helper"
if run ""; then
  fail "ad hoc: expected a program in an Ollama subfolder to stop the script"
fi
grep -q "Contents/Resources/ollama/mlx_metal_v3/helper is a program Sage does not know how to sign" "$work/err" ||
  fail "ad hoc: expected the Ollama subfolder program to be named, got: $(cat "$work/err")"
[ ! -s "$log" ] || fail "ad hoc: expected no codesign call, got: $(cat "$log")"

# A Developer ID build signs each file the right way, then the app last. With
# no profile for its bundle id, the app gets only sage.plist and carries no
# profile, even one an earlier build left.
make_app identity
printf 'old profile\n' >"$app/Contents/embedded.provisionprofile"
run "Developer ID Application: Test (TEAMID)" || fail "identity: expected success, got: $(cat "$work/err")"
[ ! -e "$app/Contents/embedded.provisionprofile" ] ||
  fail "identity: expected the leftover profile to be removed"
grep -qF "no provisioning profile at $profiles/com.example.sage-test.provisionprofile" "$work/out" ||
  fail "identity: expected the missing profile to be named, got: $(cat "$work/out")"
contents="$app/Contents"
id="Developer ID Application: Test (TEAMID)"
expected="$work/expected"
{
  echo "codesign --force --timestamp --sign $id $contents/Frameworks/libSageTest.dylib"
  echo "codesign --force --timestamp --options runtime --identifier com.example.sage-test.node --entitlements $root/scripts/entitlements/node.plist --sign $id $contents/Resources/node/bin/node"
  echo "codesign --force --timestamp --options runtime --identifier com.example.sage-test.ollama --sign $id $contents/Resources/ollama/ollama"
} | sort >"$expected"
lines=$(wc -l <"$log" | tr -d ' ')
[ "$lines" = 5 ] || fail "identity: expected 5 codesign calls, got: $(cat "$log")"
head -n 3 "$log" | sort | diff "$expected" - >/dev/null ||
  fail "identity: the nested files were signed with the wrong options: $(cat "$log")"
[ "$(sed -n 4p "$log")" = "codesign --force --timestamp --options runtime --entitlements $root/scripts/entitlements/sage.plist --sign $id $app" ] ||
  fail "identity: expected the app to be signed fourth, got: $(sed -n 4p "$log")"
[ "$(sed -n 5p "$log")" = "codesign --verify --deep --strict $app" ] ||
  fail "identity: expected a strict check last, got: $(sed -n 5p "$log")"

# A Developer ID build with an unknown program stops before it signs anything.
make_app identity-unknown
cp "$work/program" "$app/Contents/MacOS/extra"
if run "Developer ID Application: Test (TEAMID)"; then
  fail "identity: expected an unknown program to stop the script"
fi
grep -q "Contents/MacOS/extra is a program Sage does not know how to sign" "$work/err" ||
  fail "identity: expected the unknown program to be named, got: $(cat "$work/err")"
[ ! -s "$log" ] || fail "identity: expected no codesign call, got: $(cat "$log")"

# With a profile, the app carries it and gets exactly the microphone and the
# three Keychain entitlements, with its own access group. Then check-profile.sh
# reads the signed app. A profile downloaded with a browser has quarantine and
# download attributes, and the app's copy carries neither.
make_app profile
write_profile TESTTEAM00
xattr -w com.apple.quarantine '0083;00000000;Chrome;' "$profiles/com.example.sage-test.provisionprofile"
xattr -w com.apple.metadata:kMDItemWhereFroms 'https://developer.apple.com/' "$profiles/com.example.sage-test.provisionprofile"
id="Developer ID Application: Test (TESTTEAM00)"
run "$id" || fail "profile: expected success, got: $(cat "$work/err")"
cmp -s "$profiles/com.example.sage-test.provisionprofile" "$app/Contents/embedded.provisionprofile" ||
  fail "profile: expected the app to carry the profile"
for attribute in com.apple.quarantine com.apple.metadata:kMDItemWhereFroms; do
  if xattr -p "$attribute" "$app/Contents/embedded.provisionprofile" >/dev/null 2>&1; then
    fail "profile: expected the app's profile to have no $attribute"
  fi
done
[ "$(entitlement com.apple.security.device.audio-input)" = true ] ||
  fail "profile: expected the app to keep the microphone"
[ "$(entitlement com.apple.application-identifier)" = TESTTEAM00.com.example.sage-test ] ||
  fail "profile: expected the application identifier, got: $(entitlement com.apple.application-identifier)"
[ "$(entitlement com.apple.developer.team-identifier)" = TESTTEAM00 ] ||
  fail "profile: expected the team, got: $(entitlement com.apple.developer.team-identifier)"
[ "$(entitlement keychain-access-groups:0)" = TESTTEAM00.com.example.sage-test ] &&
  [ -z "$(entitlement keychain-access-groups:1)" ] ||
  fail "profile: expected one Keychain access group, the app's own"
[ "$(grep -c '<key>' "$signed_entitlements")" = 4 ] ||
  fail "profile: expected 4 entitlements, got: $(cat "$signed_entitlements")"
# A scratch file is signed and read first, to learn the identity's team and
# certificate. Then come the app's files, the app, the strict check, and
# check-profile.sh reading the signed app.
probe=$(log_line "codesign --force --timestamp=none --sign $id ")
nested=$(log_line "$contents/")
app_sign=$(grep -n -- "--sign $id $app\$" "$log" | cut -d : -f 1)
verify=$(log_line "codesign --verify --deep --strict $app")
app_read=$(grep -nF "codesign -d --extract-certificates=" "$log" | tail -n 1 | cut -d : -f 1)
[ -n "$probe" ] && [ "$probe" -lt "$nested" ] ||
  fail "profile: expected a scratch file to be signed before the app's files, got: $(cat "$log")"
[ "$nested" -lt "$app_sign" ] && [ "$app_sign" -lt "$verify" ] && [ "$verify" -lt "$app_read" ] ||
  fail "profile: expected the app to be signed, checked, then read, got: $(cat "$log")"
grep -qF "carries $profiles/com.example.sage-test.provisionprofile" "$work/out" ||
  fail "profile: expected check-profile.sh to pass the app, got: $(cat "$work/out")"
grep -c '<key>' "$root/scripts/entitlements/sage.plist" | grep -qx 1 ||
  fail "profile: changed scripts/entitlements/sage.plist"

# A profile for another team stops the build before it signs anything.
make_app profile-refused
write_profile OTHERTEAM1
if run "$id"; then
  fail "profile-refused: expected the profile to stop the script"
fi
grep -qF "is for 'OTHERTEAM1.com.example.sage-test', not TESTTEAM00.com.example.sage-test" "$work/err" ||
  fail "profile-refused: expected the wrong profile to be named, got: $(cat "$work/err")"
[ ! -s "$log" ] || fail "profile-refused: expected no codesign call, got: $(cat "$log")"
[ ! -e "$app/Contents/embedded.provisionprofile" ] ||
  fail "profile-refused: expected the app to carry no profile"

# An identity from the profile's team whose certificate the profile doesn't
# list, such as a renewed one, stops the build before any of the app is signed,
# because macOS wouldn't open the app.
make_app profile-other-certificate
write_profile TESTTEAM00
if run "$id" "another certificate"; then
  fail "profile-other-certificate: expected the script to fail"
fi
grep -qF "$id signs with a certificate that $profiles/com.example.sage-test.provisionprofile doesn't list" "$work/err" ||
  fail "profile-other-certificate: expected the certificate to be named, got: $(cat "$work/err")"
if grep -qF "$app" "$log"; then
  fail "profile-other-certificate: expected nothing in the app to be signed, got: $(cat "$log")"
fi
[ ! -e "$app/Contents/embedded.provisionprofile" ] ||
  fail "profile-other-certificate: expected the app to carry no profile"

# An identity from another team, such as a contributor's own, can't use the
# profile. The app is signed without it, as if there were none, so it opens.
make_app profile-other-team
write_profile TESTTEAM00
other="Developer ID Application: Other (OTHERTEAM1)"
run "$other" "another certificate" OTHERTEAM1 ||
  fail "profile-other-team: expected success, got: $(cat "$work/err")"
grep -qF "$profiles/com.example.sage-test.provisionprofile is for team TESTTEAM00, and $other is not" "$work/out" ||
  fail "profile-other-team: expected the skipped profile to be named, got: $(cat "$work/out")"
[ ! -e "$app/Contents/embedded.provisionprofile" ] ||
  fail "profile-other-team: expected the app to carry no profile"
grep -qF "codesign --force --timestamp --options runtime --entitlements $root/scripts/entitlements/sage.plist --sign $other $app" "$log" ||
  fail "profile-other-team: expected the app to get only sage.plist, got: $(cat "$log")"

echo "sign-app.test.sh: all cases passed"
