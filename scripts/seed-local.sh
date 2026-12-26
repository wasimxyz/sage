#!/bin/sh
# Give Sage Local a copy of the dev journal that make seed-dev wrote, so a
# `make package-local` build opens the same sample entries and chats as
# make dev. Only Sage Local's data (com.wasimxyz.sage-local) is replaced. The
# installed Sage's journal, web storage, and Keychain item are never touched,
# and the dev journal is only read. Ollama and its models in ~/.ollama stay.
set -eu

local_id="com.wasimxyz.sage-local"
dev_id="com.wasimxyz.sage-dev"
keychain_account="journal-data-key"
# Sage Local's Ollama and Chat. A listener here means a copy is still running.
local_ports="11437 2002"

fail() {
  echo "$1" >&2
  exit 1
}

# Every path is fixed. SAGE_DATA_DIR is ignored on purpose, so this script
# never deletes a folder named by the environment.
case ${HOME:-} in
  /?*) ;;
  *) fail "HOME is not set to an absolute path." ;;
esac
local_dir="$HOME/Library/Application Support/$local_id"
dev_dir="$HOME/Library/Application Support/$dev_id"
dev_db="$dev_dir/app.db"

for cmd in getconf lsof mktemp security sqlite3; do
  command -v "$cmd" >/dev/null 2>&1 || fail "Missing $cmd."
done

# What Sage Local keeps: its journal folder, its web storage and caches (macOS
# names them after the bundle id), and the folders WebKit and Metal keep under
# the per-user cache and temp folders in /var/folders.
user_cache_dir=$(getconf DARWIN_USER_CACHE_DIR 2>/dev/null || true)
user_temp_dir=$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null || true)
local_paths() {
  printf '%s\n' \
    "$local_dir" \
    "$HOME/Library/WebKit/$local_id" \
    "$HOME/Library/Caches/$local_id" \
    "$HOME/Library/HTTPStorages/$local_id" \
    "$HOME/Library/HTTPStorages/$local_id.binarycookies"
  for user_dir in "$user_cache_dir" "$user_temp_dir"; do
    case $user_dir in
      /?*/) printf '%s\n' "$user_dir$local_id" ;;
    esac
  done
}

# The only rm in this script that reaches outside the scratch folder. It
# deletes a path only when the last part is Sage Local's bundle id.
remove_local_path() {
  case $1 in
    /?*/"$local_id" | /?*/"$local_id.binarycookies") rm -rf -- "$1" ;;
    *) fail "Not deleting $1, which is not named for Sage Local." ;;
  esac
}

confirm_replace() {
  if [ "${YES:-}" = 1 ]; then
    return 0
  fi
  if [ ! -t 0 ]; then
    fail "Not replacing without a terminal. Run make seed-local YES=1 to skip the prompt."
  fi
  printf 'Delete these for good? [y/N] '
  answer=
  IFS= read -r answer || true
  case $answer in
    y|Y|yes|YES) return 0 ;;
    *)
      echo "Nothing deleted."
      return 1
      ;;
  esac
}

# The checks come first, and they delete nothing.
[ -f "$dev_db" ] || fail "There is no dev journal to copy. Run make seed-dev first."

pids=$(lsof -t -- "$local_dir/app.db" 2>/dev/null || true)
if [ -n "$pids" ]; then
  for pid in $pids; do
    name=$(ps -p "$pid" -o comm= 2>/dev/null || true)
    echo "Sage Local's database is open in process $pid${name:+ ($name)}." >&2
  done
  fail "Quit Sage Local, then run make seed-local again."
fi
for port in $local_ports; do
  if [ -n "$(lsof -nP -t -iTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)" ]; then
    fail "Port $port is in use. Quit Sage Local, then run make seed-local again."
  fi
done

# Build the copy in a scratch folder first, so a failure leaves Sage Local's
# data as it was. A backup reads one consistent state, even while the dev app
# is open.
stage=$(mktemp -d "${TMPDIR:-/tmp}/sage-seed-local.XXXXXX")
if [ -z "$stage" ] || [ ! -d "$stage" ]; then
  fail "Could not make a scratch folder for the copy."
fi
trap 'rm -rf "$stage"' EXIT
trap 'exit 1' INT TERM

# After the dev app quits, its write-ahead files are gone, and sqlite3 -readonly
# cannot open the journal without them. Nothing writes to it then, so it is
# opened as a file that does not change.
dev_source=$dev_db
if [ ! -e "$dev_db-wal" ]; then
  dev_source="file:$(printf '%s' "$dev_db" | sed 's/%/%25/g; s/?/%3f/g; s/#/%23/g')?immutable=1"
fi
sqlite3 -readonly "$dev_source" ".backup '$stage/app.db'"
# A chat with a session resumes it when it opens, and Sage Local's Chat agent
# has none of the dev app's sessions. Without one, a chat opens as its saved
# transcript. Only the copy changes.
sqlite3 "$stage/app.db" "UPDATE chat_conversation SET eve_session_id = NULL;"
# The memory marker comes too, or Sage Local would treat the copy as a journal
# that just turned memory off or on.
if [ -f "$dev_dir/.memory-feature-mode" ]; then
  cp "$dev_dir/.memory-feature-mode" "$stage/.memory-feature-mode"
fi

check=$(sqlite3 "$stage/app.db" "PRAGMA quick_check;") ||
  fail "The copy of the dev journal could not be checked. Nothing was changed."
[ "$check" = ok ] ||
  fail "The copy of the dev journal failed its check. Nothing was changed."

# A password slot and a recovery slot each hold a key setting and a wrapped
# key, and a slot opens the journal only while it is complete (see
# src/vault.zig). Touch ID alone opens a journal through the dev app's
# Keychain item, which this script does not copy. So a copy with no password
# slot would open only with its recovery key.
slots=$(sqlite3 "$stage/app.db" "SELECT
  coalesce((SELECT value FROM app_setting WHERE key = 'enc.enabled'), ''),
  coalesce((SELECT length(value) FROM app_setting WHERE key = 'enc.kdf'), 0),
  coalesce((SELECT length(value) FROM app_setting WHERE key = 'enc.wrapped_key'), 0),
  coalesce((SELECT length(value) FROM app_setting WHERE key = 'enc.recovery_kdf'), 0),
  coalesce((SELECT length(value) FROM app_setting WHERE key = 'enc.recovery_wrapped_key'), 0);") ||
  fail "The copy of the dev journal has no settings table. Nothing was changed."
IFS='|' read -r enc_enabled kdf_len wrapped_len recovery_kdf_len recovery_wrapped_len <<EOF
$slots
EOF
if [ "$enc_enabled" = true ] &&
  { [ "$kdf_len" -eq 0 ] || [ "$wrapped_len" -eq 0 ]; } &&
  [ "$recovery_kdf_len" -gt 0 ] && [ "$recovery_wrapped_len" -gt 0 ]; then
  fail "The dev journal is encrypted with no password. Sage Local could open the copy only with its recovery key, because the Touch ID key stays with the dev app. Set a password in make dev, or turn encryption off there, then run make seed-local again."
fi

# An encrypted copy with Touch ID on would read Sage Local's Touch ID key at
# unlock. A build with a provisioning profile keeps that key in the data
# protection keychain, and the security tool is "primarily focused on the
# file-based keychain" (Apple TN3137), so this script can't count on deleting
# it. Touch ID goes off in the copy instead, and the password still opens it.
# Without encryption, Touch ID reads no key, so it stays on.
touch_id=$(sqlite3 "$stage/app.db" "SELECT coalesce((SELECT value FROM app_setting WHERE key = 'lock.touch_id'), '');")
touch_id_off=false
if [ "$enc_enabled" = true ] && [ "$kdf_len" -gt 0 ] && [ "$wrapped_len" -gt 0 ] && [ "$touch_id" = true ]; then
  sqlite3 "$stage/app.db" "UPDATE app_setting SET value = 'false' WHERE key = 'lock.touch_id';"
  touch_id_off=true
fi

existing=$(local_paths | while IFS= read -r path; do
  if [ -e "$path" ]; then
    printf '%s\n' "$path"
  fi
done)

keychain=false
if security find-generic-password -s "$local_id" -a "$keychain_account" >/dev/null 2>&1; then
  keychain=true
fi

if [ -n "$existing" ] || [ "$keychain" = true ]; then
  echo "This deletes Sage Local's data, and then copies in the dev journal:"
  if [ -n "$existing" ]; then
    printf '%s\n' "$existing" | sed 's/^/  /'
  fi
  if [ "$keychain" = true ]; then
    echo "  Keychain item $keychain_account ($local_id)"
  fi
  confirm_replace || exit 0
  # The Keychain item goes first. If it can't be deleted, nothing else has
  # changed, and the script can run again.
  if [ "$keychain" = true ]; then
    security delete-generic-password -s "$local_id" -a "$keychain_account" >/dev/null 2>&1 ||
      fail "Could not delete the Keychain item. Remove $keychain_account ($local_id) in Keychain Access, then run make seed-local again."
  fi
  # Web storage matters too: every copy of the dev journal has the same journal
  # id, so a waiting delete made in an earlier copy would run in the new one.
  printf '%s\n' "$existing" | while IFS= read -r path; do
    [ -z "$path" ] || remove_local_path "$path"
  done
fi

mkdir -p "$local_dir"
mv "$stage/app.db" "$local_dir/app.db"
if [ -f "$stage/.memory-feature-mode" ]; then
  mv "$stage/.memory-feature-mode" "$local_dir/.memory-feature-mode"
fi

echo "Sage Local now has a copy of the dev journal. Open Sage Local to use it. Run make package-local first if you haven't built it."
if [ "$touch_id_off" = true ]; then
  echo "Touch ID is off in the copy, because an old Touch ID key could still be in Sage Local's Keychain. Unlock with the password, then turn Touch ID on in Settings to store this journal's key."
fi
