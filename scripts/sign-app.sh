#!/bin/sh
# Sign a packaged Sage .app. Usage:
#   sign-app.sh Sage.app
#
# With no SAGE_SIGN_IDENTITY, sign ad hoc, so a local build still launches on
# Apple silicon. With SAGE_SIGN_IDENTITY set to a Developer ID Application
# identity, sign each piece of code from the inside out, as notarization needs:
# libraries with a secure timestamp, then the helper programs and the app with
# the hardened runtime too. Apple says never to sign with --deep, because it
# gives every file the same options.
set -eu

root="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
app="${1:-}"

if [ -z "$app" ] || [ ! -d "$app" ]; then
  echo "sign-app: no .app bundle at '$app'" >&2
  exit 1
fi

identity="${SAGE_SIGN_IDENTITY:-}"

if [ -z "$identity" ]; then
  if command -v codesign >/dev/null 2>&1; then
    codesign --force --deep --sign - "$app"
  fi
  exit 0
fi

contents="$app/Contents"
entitlements="$root/scripts/entitlements"
bundle_id="$(plutil -extract CFBundleIdentifier raw "$contents/Info.plist")"
main="$contents/MacOS/$(plutil -extract CFBundleExecutable raw "$contents/Info.plist")"

work="$(mktemp -d "${TMPDIR:-/tmp}/sage-sign.XXXXXX")"
trap 'rm -rf "$work"' EXIT
list="$work/mach-o"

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
grep '| Mach-O' "$work/files" >"$list" || true

signed=0
while IFS='|' read -r path kind; do
  rel="${path#"$app"/}"
  case "$kind" in
    *"shared library"* | *" bundle "*)
      # Apple: entitlements on library code do nothing useful and can stop
      # it from loading, and the hardened runtime is for programs.
      codesign --force --timestamp --sign "$identity" "$path"
      ;;
    *executable*)
      if [ "$path" = "$main" ]; then
        # Signed with the bundle below.
        continue
      fi
      case "$path" in
        "$contents/Resources/node/bin/node")
          # V8 compiles JavaScript into memory, which the hardened runtime
          # allows only with allow-jit.
          codesign --force --timestamp --options runtime \
            --identifier "$bundle_id.node" \
            --entitlements "$entitlements/node.plist" \
            --sign "$identity" "$path"
          ;;
        "$contents/Resources/ollama/"*/*)
          echo "sign-app: $rel is a program Sage does not know how to sign. Add it to scripts/sign-app.sh." >&2
          exit 1
          ;;
        "$contents/Resources/ollama/"*)
          # Ollama's own programs. Its upstream signature uses the hardened
          # runtime with no entitlements, and so does this one.
          codesign --force --timestamp --options runtime \
            --identifier "$bundle_id.$(basename "$path")" \
            --sign "$identity" "$path"
          ;;
        *)
          echo "sign-app: $rel is a program Sage does not know how to sign. Add it to scripts/sign-app.sh." >&2
          exit 1
          ;;
      esac
      ;;
    *)
      echo "sign-app: $rel is a Mach-O file Sage does not know how to sign:$kind" >&2
      exit 1
      ;;
  esac
  signed=$((signed + 1))
done <"$list"

# The app last, since its seal covers everything inside it. codesign takes the
# identifier from the bundle id, which the updater checks.
codesign --force --timestamp --options runtime \
  --entitlements "$entitlements/sage.plist" \
  --sign "$identity" "$app"

codesign --verify --deep --strict "$app"
echo "Signed $signed files and $app with $identity"
