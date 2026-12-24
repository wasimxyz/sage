#!/bin/sh
# notarize.sh stops before the long upload when syspolicy_check finds more
# than a warning, except for the Internal Xprotect Error that GitHub's macOS
# runners give for any app, and the Gatekeeper rejection that macOS 27.2.1
# gives for any app that is not notarized yet. Each case runs notarize.sh on a
# fake app with a stub syspolicy_check and spctl that print saved output, and
# stub xcrun and ditto that only log, so the test never contacts Apple. It
# needs plutil, so it skips outside macOS.
set -eu

if [ "$(uname -s)" != Darwin ]; then
  echo "notarize.test.sh: skipped, it needs macOS"
  exit 0
fi

root=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd)
script="$root/scripts/notarize.sh"

fail() {
  echo "$1" >&2
  exit 1
}

work=$(mktemp -d "${TMPDIR:-/tmp}/sage-notarize-test.XXXXXX")
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT

stubs="$work/stubs"
mkdir -p "$stubs" "$work/Sage.app/Contents"
cat >"$stubs/syspolicy_check" <<'EOF'
#!/bin/sh
cat "$STUB_PRECHECK"
exit "$STUB_PRECHECK_EXIT"
EOF
cat >"$stubs/spctl" <<'EOF'
#!/bin/sh
echo "spctl $*" >>"$STUB_SPCTL_LOG"
printf '%s\n' "$STUB_SPCTL" >&2
exit 3
EOF
cat >"$stubs/ditto" <<'EOF'
#!/bin/sh
for last do :; done
: >"$last"
EOF
cat >"$stubs/xcrun" <<'EOF'
#!/bin/sh
echo "xcrun $1 $2" >>"$STUB_LOG"
case "$1 $2" in
  "notarytool submit") echo '{"id": "stub-id", "status": "Accepted"}' ;;
esac
EOF
chmod +x "$stubs/syspolicy_check" "$stubs/spctl" "$stubs/ditto" "$stubs/xcrun"

# What spctl says about a signed app that is not notarized yet.
unnotarized="Sage.app: rejected
source=Unnotarized Developer ID
origin=Developer ID Application: Test (TESTTEAM00)"
assessment="$unnotarized"

# Run notarize.sh with $1 as syspolicy_check's output, $2 as its exit code, and
# $assessment as spctl's output.
notarize() {
  STUB_PRECHECK="$work/$1.json" STUB_PRECHECK_EXIT="$2" STUB_LOG="$work/$1.log" \
    STUB_SPCTL="$assessment" STUB_SPCTL_LOG="$work/$1.spctl" \
    PATH="$stubs:$PATH" SAGE_SIGN_IDENTITY="Developer ID Application: Test (TESTTEAM00)" SAGE_NOTARY_PROFILE=test \
    sh "$script" "$work/Sage.app" >"$work/$1.out" 2>&1
}

expect_sent() {
  notarize "$1" "$2" || fail "notarize.sh stopped on $1: $(cat "$work/$1.out")"
  grep -qx "xcrun notarytool submit" "$work/$1.log" || fail "notarize.sh did not send $1 to the notary service"
  grep -qx "xcrun stapler staple" "$work/$1.log" || fail "notarize.sh did not staple $1"
}

expect_stopped() {
  if notarize "$1" "$2"; then
    fail "notarize.sh sent $1, which it should stop on"
  fi
  grep -q "notarize: syspolicy_check found a problem" "$work/$1.out" ||
    fail "notarize.sh stopped on $1 without saying why: $(cat "$work/$1.out")"
  [ ! -e "$work/$1.log" ] || fail "notarize.sh called xcrun for $1 after the check failed"
}

warning() {
  cat <<EOF
{
  "SyspolicyCheckAdditionalInformation" : "",
  "SyspolicyCheckAdvice" : "Move this Mach-o to a location that is not Resources/.",
  "SyspolicyCheckErrorLevel" : "Warning",
  "SyspolicyCheckErrorFile" : "/Users/runner/work/sage/sage/zig-out/package/Sage.app/Contents/Resources/$1",
  "SyspolicyCheckLongError" : "Resources directory contains Mach-o binaries.",
  "SyspolicyCheckShortError" : "Incorrect Bundle Structure"
}
EOF
}

# The entry a macos-26 runner gave on 2026-11-30, word for word.
xprotect() {
  cat <<'EOF'
{
  "SyspolicyCheckLongError" : "One or more files in your application triggered an Xprotect error.",
  "SyspolicyCheckAdvice" : "Please take a sysdiagnose and file a Feedback using Feedback Assistant.app.",
  "SyspolicyCheckDocumentationLink" : "",
  "SyspolicyCheckErrorLevel" : "Fatal",
  "SyspolicyCheckAdditionalInformation" : "",
  "SyspolicyCheckShortError" : "Internal Xprotect Error"
}
EOF
}

# The entry macOS 27.2.1 gave on 2026-12-24 for Sage 0.6.9 and for a tiny
# signed app, before either was notarized. Only the path is shortened.
gatekeeper() {
  cat <<'EOF'
{
  "SyspolicyCheckAdvice" : "",
  "SyspolicyCheckErrorLevel" : "Fatal",
  "SyspolicyCheckLongError" : "Gatekeeper rejected this file. If there isn't a more descriptive error elsewhere in this output, please file a Feedback through Feedback Assistant.app so we can continue to improve syspolicy_check. Please include the app bundle you are checking and a sysdiagnose taken immediately after running syspolicy_check.",
  "SyspolicyCheckAdditionalInformation" : "",
  "SyspolicyCheckDocumentationLink" : "https://developer.apple.com/forums/thread/706442",
  "SyspolicyCheckShortError" : "Codesign Error",
  "SyspolicyCheckErrorFile" : "Sage.app/Contents/MacOS/Sage"
}
EOF
}

# What the same Mac gave for an app with a file that changed after signing.
modified() {
  cat <<'EOF'
{
  "SyspolicyCheckErrorLevel" : "Fatal",
  "SyspolicyCheckErrorFile" : "Sage.app/Contents/Resources/note.txt",
  "SyspolicyCheckLongError" : "File modified after outer app bundle was codesigned.",
  "SyspolicyCheckShortError" : "Codesign Error"
}
EOF
}

signature() {
  cat <<'EOF'
{
  "SyspolicyCheckErrorLevel" : "Error",
  "SyspolicyCheckErrorFile" : "/Users/runner/work/sage/sage/zig-out/package/Sage.app/Contents/MacOS/Sage",
  "SyspolicyCheckLongError" : "The signature does not include a secure timestamp.",
  "SyspolicyCheckShortError" : "Codesign Error"
}
EOF
}

fatal() {
  cat <<'EOF'
{
  "SyspolicyCheckErrorLevel" : "Fatal",
  "SyspolicyCheckErrorFile" : "/Users/runner/work/sage/sage/zig-out/package/Sage.app/Contents/MacOS/Sage",
  "SyspolicyCheckLongError" : "The app is not signed with a valid Developer ID certificate.",
  "SyspolicyCheckShortError" : "Invalid Signature"
}
EOF
}

output() {
  printf '{"output": [%s]}\n' "$1"
}

# What the runner gave: warnings for the programs in Contents/Resources, and
# the Internal Xprotect Error.
output "$(warning node/bin/node),$(warning ollama/ollama),$(xprotect)" >"$work/runner.json"
expect_sent runner 70
grep -q "2 Resources directory contains Mach-o binaries." "$work/runner.out" ||
  fail "notarize.sh did not list the warnings: $(cat "$work/runner.out")"
grep -q "syspolicy_check gave an Internal Xprotect Error" "$work/runner.out" ||
  fail "notarize.sh skipped the Internal Xprotect Error without saying so"

output "$(warning node/bin/node)" >"$work/warnings.json"
expect_sent warnings 70
if grep -q "Internal Xprotect Error" "$work/warnings.out"; then
  fail "notarize.sh mentioned an Internal Xprotect Error that syspolicy_check did not give"
fi

# An app that is not notarized yet, on macOS 27.2.1.
output "$(gatekeeper)" >"$work/unnotarized.json"
expect_sent unnotarized 70
grep -qx -- "spctl --assess -vv --type exec $work/Sage.app" "$work/unnotarized.spctl" ||
  fail "notarize.sh did not ask Gatekeeper why it rejected the app"
grep -q "only because it is not notarized yet" "$work/unnotarized.out" ||
  fail "notarize.sh skipped the Gatekeeper finding without saying so"
if grep -q "these warnings" "$work/unnotarized.out"; then
  fail "notarize.sh listed warnings that syspolicy_check did not give"
fi

# The same finding stops the upload when Gatekeeper has another reason or
# gives none.
n=0
for assessment in "Sage.app: rejected
source=no usable signature" "Sage.app: CSSMERR_TP_CERT_REVOKED" "Sage.app: rejected" ""; do
  n=$((n + 1))
  output "$(gatekeeper)" >"$work/other-reason-$n.json"
  expect_stopped "other-reason-$n" 70
done
grep -q "source=no usable signature" "$work/other-reason-1.out" ||
  fail "notarize.sh did not print why Gatekeeper rejected the app"
assessment="$unnotarized"

# It never hides another finding, before or after it.
output "$(gatekeeper),$(modified)" >"$work/then-modified.json"
expect_stopped then-modified 70

output "$(signature),$(gatekeeper)" >"$work/signature-first.json"
expect_stopped signature-first 70

output "$(modified)" >"$work/modified.json"
expect_stopped modified 70

: >"$work/clean.json"
expect_sent clean 0

output "$(warning node/bin/node),$(xprotect),$(signature)" >"$work/real-error.json"
expect_stopped real-error 70

output "$(signature)" >"$work/error.json"
expect_stopped error 70

output "$(xprotect),$(fatal)" >"$work/other-fatal.json"
expect_stopped other-fatal 70

: >"$work/no-output.json"
expect_stopped no-output 1

printf 'syspolicy_check: could not open the app\n' >"$work/not-json.json"
expect_stopped not-json 1

printf '{"output": "unexpected"}\n' >"$work/not-a-list.json"
expect_stopped not-a-list 70

echo "notarize.test.sh: passed"
