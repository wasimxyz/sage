#!/bin/sh
# Send a signed Sage .app or DMG to Apple's notary service, then staple the
# ticket to it so Gatekeeper can check it offline. Usage:
#   notarize.sh Sage.app
#   notarize.sh Sage-0.6.4-macos.dmg
#
# Credentials: SAGE_NOTARY_PROFILE names a notarytool Keychain profile on your
# Mac. The release workflow sets SAGE_NOTARY_KEY (the .p8 file),
# SAGE_NOTARY_KEY_ID, and SAGE_NOTARY_ISSUER instead.
#
# Apple notarizes only Developer ID code, so without SAGE_SIGN_IDENTITY the
# app is signed ad hoc and this script skips it.
set -eu

target="${1:-}"

if [ -z "$target" ] || [ ! -e "$target" ]; then
  echo "notarize: no file at '$target'" >&2
  exit 1
fi

if [ -z "${SAGE_SIGN_IDENTITY:-}" ]; then
  echo "notarize: skipped $target, because SAGE_SIGN_IDENTITY is not set and Apple does not notarize ad hoc builds"
  exit 0
fi

# Keep the credentials in "$@" so they are never split or printed.
if [ -n "${SAGE_NOTARY_PROFILE:-}" ]; then
  set -- --keychain-profile "$SAGE_NOTARY_PROFILE"
elif [ -n "${SAGE_NOTARY_KEY:-}" ] && [ -n "${SAGE_NOTARY_KEY_ID:-}" ] && [ -n "${SAGE_NOTARY_ISSUER:-}" ]; then
  set -- --key "$SAGE_NOTARY_KEY" --key-id "$SAGE_NOTARY_KEY_ID" --issuer "$SAGE_NOTARY_ISSUER"
else
  echo "notarize: set SAGE_NOTARY_PROFILE, or SAGE_NOTARY_KEY, SAGE_NOTARY_KEY_ID, and SAGE_NOTARY_ISSUER" >&2
  exit 1
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/sage-notarize.XXXXXX")"
trap 'rm -rf "$work"' EXIT

case "$target" in
  *.app)
    # The same checks the notary service runs, before a long upload. It
    # exits with an error on warnings too, and it warns about every file of
    # code in Contents/Resources, where Sage keeps Node.js and Ollama
    # (scripts/README.md). So only a finding worse than a warning stops here.
    #
    # GitHub's macOS runners also give a Fatal "Internal Xprotect Error" for
    # any app, even a tiny signed one, and a Mac does not. That is the check
    # failing, not a finding, and the notary service runs its own malware
    # scan, so it does not stop here either.
    #
    # macOS 27.2.1 gives a Fatal "Gatekeeper rejected this file" for any app
    # that is not notarized yet, which is every app sent here. Some signing
    # problems give only that line too, so ask Gatekeeper for its reason, and
    # stop unless the reason is the missing notarization.
    precheck="$work/precheck.json"
    if ! syspolicy_check notary-submission "$target" --json >"$precheck" 2>"$work/precheck.err"; then
      count="$(plutil -extract output raw "$precheck" 2>/dev/null || true)"
      case "$count" in
        '' | *[!0-9]*) count=0 ;;
      esac
      warnings="$work/precheck-warnings.txt"
      : >"$warnings"
      blocking=false
      xprotect=false
      gatekeeper=false
      i=0
      while [ "$i" -lt "$count" ]; do
        level="$(plutil -extract "output.$i.SyspolicyCheckErrorLevel" raw "$precheck" 2>/dev/null || true)"
        short="$(plutil -extract "output.$i.SyspolicyCheckShortError" raw "$precheck" 2>/dev/null || true)"
        long="$(plutil -extract "output.$i.SyspolicyCheckLongError" raw "$precheck" 2>/dev/null || true)"
        if [ "$short" = "Internal Xprotect Error" ]; then
          xprotect=true
        elif [ "$level" = Warning ]; then
          printf '%s\n' "$long" >>"$warnings"
        else
          case "$long" in
            "Gatekeeper rejected this file."*) gatekeeper=true ;;
            *) blocking=true ;;
          esac
        fi
        i=$((i + 1))
      done
      if [ "$gatekeeper" = true ]; then
        assessment="$(spctl --assess -vv --type exec "$target" 2>&1 || true)"
        case "$assessment" in
          *"source=Unnotarized Developer ID"*) ;;
          *)
            blocking=true
            printf '%s\n' "$assessment" >&2
            ;;
        esac
      fi
      if [ "$count" -eq 0 ] || [ "$blocking" = true ]; then
        cat "$precheck" "$work/precheck.err" >&2
        echo "notarize: syspolicy_check found a problem the notary service would reject" >&2
        exit 1
      fi
      if [ -s "$warnings" ]; then
        echo "syspolicy_check gave these warnings:"
        sort "$warnings" | uniq -c
      fi
      if [ "$xprotect" = true ]; then
        echo "syspolicy_check gave an Internal Xprotect Error, which GitHub's macOS runners give for any app. The notary service runs its own malware scan."
      fi
      if [ "$gatekeeper" = true ]; then
        echo "Gatekeeper rejects $target only because it is not notarized yet. The notary service checks how it is signed."
      fi
    fi
    # Apple cannot staple a ZIP, so send a ZIP and staple the app itself.
    upload="$work/$(basename "$target" .app).zip"
    ditto -c -k --keepParent "$target" "$upload"
    ;;
  *.dmg)
    upload="$target"
    ;;
  *)
    echo "notarize: $target is not an .app or a .dmg" >&2
    exit 1
    ;;
esac

echo "Sending $target to Apple's notary service. This can take several minutes."
submitted=true
xcrun notarytool submit "$upload" "$@" --wait --timeout 1h --output-format json >"$work/submit.json" || submitted=false
id="$(plutil -extract id raw "$work/submit.json" 2>/dev/null || true)"
status="$(plutil -extract status raw "$work/submit.json" 2>/dev/null || true)"

# Apple says to read the log even when notarization succeeds, since it also
# lists warnings.
if [ -n "$id" ]; then
  echo "Notary log for submission $id:"
  xcrun notarytool log "$id" "$@" || true
fi

if [ "$submitted" != true ] || [ "$status" != Accepted ]; then
  echo "notarize: Apple did not accept $target (status: ${status:-none})" >&2
  cat "$work/submit.json" >&2 || true
  exit 1
fi

xcrun stapler staple "$target"
xcrun stapler validate "$target"
echo "Notarized and stapled $target"
