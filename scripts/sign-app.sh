#!/bin/sh
# Sign a packaged Sage .app. Usage:
#   sign-app.sh Sage.app
#
# First sort every Mach-O file in the app by how it gets signed, and stop on a
# program Sage does not know. Every build does this, so `make package-local`
# finds a new program long before a release does.
#
# With no SAGE_SIGN_IDENTITY, sign ad hoc, so a local build still launches on
# Apple silicon. With SAGE_SIGN_IDENTITY set to a Developer ID Application
# identity, sign each piece of code from the inside out, as notarization needs:
# libraries with a secure timestamp, then the helper programs and the app with
# the hardened runtime too. Apple says never to sign with --deep, because it
# gives every file the same options.
#
# A Developer ID build whose bundle id has a profile in scripts/profiles (or
# SAGE_PROFILE_DIR) carries that profile, and the app also gets the Keychain
# entitlements it allows. An identity from another team signs the app without
# them, and an identity from the profile's team whose certificate the profile
# doesn't list stops the build before anything is signed. Any other build gets
# neither, because macOS won't open an app that claims them without a matching
# profile.
set -eu

root="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
app="${1:-}"

if [ -z "$app" ] || [ ! -d "$app" ]; then
  echo "sign-app: no .app bundle at '$app'" >&2
  exit 1
fi

identity="${SAGE_SIGN_IDENTITY:-}"
contents="$app/Contents"
entitlements="$root/scripts/entitlements"
main="$contents/MacOS/$(plutil -extract CFBundleExecutable raw "$contents/Info.plist")"

work="$(mktemp -d "${TMPDIR:-/tmp}/sage-sign.XXXXXX")"
trap 'rm -rf "$work"' EXIT
plan="$work/plan"
: >"$plan"

unknown_program() {
  echo "sign-app: $1 is a program Sage does not know how to sign. Add it to scripts/sign-app.sh." >&2
  exit 1
}

# Find every Mach-O file. `file` takes them in batches, and skipping its text
# tests keeps a bundle of thousands of agent files to a few seconds. The
# folders go in "$@", because Sage Local's path has a space.
set --
for dir in "$contents/MacOS" "$contents/Frameworks" "$contents/Resources"; do
  if [ -d "$dir" ]; then
    set -- "$@" "$dir"
  fi
done
if [ "$#" -eq 0 ]; then
  echo "sign-app: $app has no Contents/MacOS, Frameworks, or Resources folder" >&2
  exit 1
fi
find "$@" -type f -exec file -N -F '|' \
  -e ascii -e encoding -e tokens -e cdf -e compress -e elf -e tar -e json -e csv -e text {} + >"$work/files"
grep '| Mach-O' "$work/files" >"$work/mach-o" || true

# Each line of the plan is how to sign a file, then its path. The main
# executable is left out, because it is signed with the bundle.
while IFS='|' read -r path kind; do
  rel="${path#"$app"/}"
  case "$kind" in
    *"shared library"* | *" bundle "*)
      how=library
      ;;
    *executable*)
      case "$path" in
        "$main") continue ;;
        "$contents/Resources/node/bin/node") how=node ;;
        "$contents/Resources/ollama/"*/*) unknown_program "$rel" ;;
        "$contents/Resources/ollama/"*) how=ollama ;;
        *) unknown_program "$rel" ;;
      esac
      ;;
    *)
      echo "sign-app: $rel is a Mach-O file Sage does not know how to sign:$kind" >&2
      exit 1
      ;;
  esac
  printf '%s|%s\n' "$how" "$path" >>"$plan"
done <"$work/mach-o"

# A profile an earlier build left goes, so only a build that checks one below
# carries it.
rm -f "$contents/embedded.provisionprofile"

if [ -z "$identity" ]; then
  if command -v codesign >/dev/null 2>&1; then
    codesign --force --deep --sign - "$app"
  fi
  exit 0
fi

bundle_id="$(plutil -extract CFBundleIdentifier raw "$contents/Info.plist")"

# The Keychain entitlements let Touch ID keep the journal key in the data
# protection keychain. Only an identity from the profile's team, with a
# certificate the profile lists, can use the profile.
profile="${SAGE_PROFILE_DIR:-$root/scripts/profiles}/$bundle_id.provisionprofile"
app_entitlements="$entitlements/sage.plist"
use_profile=false
if [ -f "$profile" ]; then
  sh "$root/scripts/check-profile.sh" "$profile" "$bundle_id"
  security cms -D -i "$profile" -o "$work/profile.plist"
  team="$(plutil -extract TeamIdentifier.0 raw "$work/profile.plist")"
  # Sign a scratch file first, to learn the identity's team and certificate
  # before any of the app is signed. It needs no secure timestamp.
  printf 'sage\n' >"$work/probe"
  codesign --force --timestamp=none --sign "$identity" "$work/probe"
  signer_team="$(codesign -dv "$work/probe" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
  if [ "$signer_team" = "$team" ]; then
    if ! sh "$root/scripts/check-profile.sh" "$profile" "$bundle_id" --signer "$work/probe"; then
      echo "sign-app: $identity signs with a certificate that $profile doesn't list. A new certificate needs new profiles, as docs/release.md explains." >&2
      exit 1
    fi
    use_profile=true
  else
    echo "sign-app: $profile is for team $team, and $identity is not, so Touch ID keeps the journal key in the login keychain"
  fi
else
  echo "sign-app: no provisioning profile at $profile, so Touch ID keeps the journal key in the login keychain"
fi

# The app's entitlements name its own access group, never the profile's
# wildcard. The profile goes in as a new file, so it doesn't get the quarantine
# and download attributes a browser gave it, which cp keeps even with -X.
if [ "$use_profile" = true ]; then
  app_entitlements="$work/sage.plist"
  cp "$entitlements/sage.plist" "$app_entitlements"
  /usr/libexec/PlistBuddy \
    -c "Add :com.apple.application-identifier string $team.$bundle_id" \
    -c "Add :com.apple.developer.team-identifier string $team" \
    -c "Add :keychain-access-groups array" \
    -c "Add :keychain-access-groups:0 string $team.$bundle_id" \
    "$app_entitlements"
  cat "$profile" >"$contents/embedded.provisionprofile"
fi

signed=0
while IFS='|' read -r how path; do
  case "$how" in
    library)
      # Apple: entitlements on library code do nothing useful and can stop
      # it from loading, and the hardened runtime is for programs.
      codesign --force --timestamp --sign "$identity" "$path"
      ;;
    node)
      # V8 compiles JavaScript into memory, which the hardened runtime
      # allows only with allow-jit.
      codesign --force --timestamp --options runtime \
        --identifier "$bundle_id.node" \
        --entitlements "$entitlements/node.plist" \
        --sign "$identity" "$path"
      ;;
    ollama)
      # Ollama's own programs. Its upstream signature uses the hardened
      # runtime with no entitlements, and so does this one.
      codesign --force --timestamp --options runtime \
        --identifier "$bundle_id.$(basename "$path")" \
        --sign "$identity" "$path"
      ;;
  esac
  signed=$((signed + 1))
done <"$plan"

# The app last, since its seal covers everything inside it. codesign takes the
# identifier from the bundle id, which the updater checks.
codesign --force --timestamp --options runtime \
  --entitlements "$app_entitlements" \
  --sign "$identity" "$app"

codesign --verify --deep --strict "$app"
if [ "$use_profile" = true ]; then
  sh "$root/scripts/check-profile.sh" "$profile" "$bundle_id" "$app"
fi
echo "Signed $signed files and $app with $identity"
