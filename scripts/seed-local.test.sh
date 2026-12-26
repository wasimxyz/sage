#!/bin/sh
# seed-local.sh replaces Sage Local's data and nothing else. Every case runs
# against a fake HOME, with stubs for lsof, ps, security, and getconf, so the
# test never looks at running processes, the login keychain, or the real
# /var/folders. sqlite3 is the real one, on a small fixture.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
script="$root/scripts/seed-local.sh"

fail() {
  echo "$1" >&2
  exit 1
}

scratch=$(mktemp -d "${TMPDIR:-/tmp}/sage-seed-local-test.XXXXXX")
cleanup() {
  rm -rf "$scratch"
}
trap cleanup EXIT
# The script opens a closed dev journal by URI, where these characters have
# meanings of their own, so every path in the test holds them.
work="$scratch/50%25 ?a#b"
mkdir "$work"

home="$work/home"
var="$work/var"
tmp="$work/tmp"
stubs="$work/stubs"
elsewhere="$work/elsewhere"
keychain_dir="$work/keychain"
security_log="$work/security.log"
support="$home/Library/Application Support"
dev_data="$support/com.wasimxyz.sage-dev"
local_data="$support/com.wasimxyz.sage-local"
packaged_data="$support/com.wasimxyz.sage"
dev_reference="$work/dev-app.db"

mkdir -p "$stubs"
cat >"$stubs/lsof" <<'EOF'
#!/bin/sh
# A port query answers with a process when the port is in STUB_LSOF_PORTS. A
# file query answers with STUB_LSOF_PIDS.
for arg in "$@"; do
  case $arg in
    -iTCP:*)
      port=${arg#-iTCP:}
      case " ${STUB_LSOF_PORTS:-} " in
        *" $port "*) echo 4242; exit 0 ;;
      esac
      exit 1
      ;;
  esac
done
[ -n "${STUB_LSOF_PIDS:-}" ] || exit 1
printf '%s\n' $STUB_LSOF_PIDS
EOF
cat >"$stubs/security" <<'EOF'
#!/bin/sh
echo "$*" >>"$STUB_SECURITY_LOG"
command=$1
shift
service=
while [ $# -gt 0 ]; do
  if [ "$1" = -s ]; then
    service=$2
  fi
  shift
done
case $command in
  find-generic-password) [ -e "$STUB_KEYCHAIN_DIR/$service" ] ;;
  delete-generic-password) rm -f "$STUB_KEYCHAIN_DIR/$service" ;;
  *) exit 1 ;;
esac
EOF
cat >"$stubs/ps" <<'EOF'
#!/bin/sh
echo Sage
EOF
cat >"$stubs/getconf" <<'EOF'
#!/bin/sh
case $1 in
  DARWIN_USER_CACHE_DIR) echo "$STUB_VAR/C/" ;;
  DARWIN_USER_TEMP_DIR) echo "$STUB_VAR/T/" ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$stubs/lsof" "$stubs/ps" "$stubs/security" "$stubs/getconf"

# A dev journal with three chats, two of which hold an eve session. EXTRA is
# more SQL for the app_setting rows.
make_dev_db() {
  rm -f "$dev_data/app.db" "$dev_data/app.db-wal" "$dev_data/app.db-shm"
  sqlite3 "$dev_data/app.db" <<EOF
CREATE TABLE app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE chat_conversation (id INTEGER PRIMARY KEY, title TEXT NOT NULL, eve_session_id TEXT);
INSERT INTO chat_conversation (title, eve_session_id) VALUES ('one', 'wrun_a'), ('two', NULL), ('three', 'wrun_b');
INSERT INTO app_setting (key, value) VALUES ('onboarding.state', 'done');
${1:-}
EOF
  cp "$dev_data/app.db" "$dev_reference"
}

# The dev app keeps its journal in write-ahead mode, and a clean quit leaves
# no -wal or -shm file. macOS's own sqlite3 leaves both, so they are deleted
# here, once the checkpoint has emptied them.
close_dev_db() {
  sqlite3 "$dev_data/app.db" "PRAGMA journal_mode = WAL; PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null
  rm -f "$dev_data/app.db-wal" "$dev_data/app.db-shm"
  cp "$dev_data/app.db" "$dev_reference"
}

# While the dev app is open, its newest rows can be in the -wal file alone.
open_dev_db() {
  sqlite3 "$dev_data/app.db" >/dev/null <<EOF
.dbconfig no_ckpt_on_close on
PRAGMA journal_mode = WAL;
INSERT INTO chat_conversation (title) VALUES ('four');
EOF
  cp "$dev_data/app.db" "$dev_reference"
}

seed() {
  rm -rf "$home" "$var" "$tmp" "$elsewhere" "$keychain_dir"
  mkdir -p \
    "$dev_data" \
    "$local_data/State" \
    "$local_data/eve/.eve/.workflow-data" \
    "$local_data/ollama" \
    "$packaged_data/State" \
    "$home/Library/WebKit/com.wasimxyz.sage-local" \
    "$home/Library/WebKit/com.wasimxyz.sage" \
    "$home/Library/Caches/com.wasimxyz.sage-local" \
    "$home/Library/Caches/com.wasimxyz.sage" \
    "$home/Library/HTTPStorages" \
    "$home/Library/Preferences" \
    "$var/C/com.wasimxyz.sage-local" \
    "$var/C/com.wasimxyz.sage" \
    "$var/T/com.wasimxyz.sage-local" \
    "$var/T/com.wasimxyz.sage" \
    "$tmp" \
    "$elsewhere" \
    "$keychain_dir"
  echo old >"$local_data/app.db"
  echo old-marker >"$local_data/.memory-feature-mode"
  echo window >"$local_data/State/windows.zon"
  echo session >"$local_data/eve/.eve/.workflow-data/world.db"
  echo model >"$local_data/ollama/note"
  echo real-journal >"$packaged_data/app.db"
  echo window >"$packaged_data/State/windows.zon"
  echo cookies >"$home/Library/HTTPStorages/com.wasimxyz.sage-local.binarycookies"
  echo cookies >"$home/Library/HTTPStorages/com.wasimxyz.sage.binarycookies"
  echo prefs >"$home/Library/Preferences/com.wasimxyz.sage.plist"
  echo storage >"$home/Library/WebKit/com.wasimxyz.sage-local/local"
  echo storage >"$home/Library/WebKit/com.wasimxyz.sage/local"
  echo cache >"$var/C/com.wasimxyz.sage-local/x"
  echo cache >"$var/C/com.wasimxyz.sage/x"
  echo temp >"$var/T/com.wasimxyz.sage-local/x"
  echo temp >"$var/T/com.wasimxyz.sage/x"
  echo elsewhere >"$elsewhere/app.db"
  echo on >"$dev_data/.memory-feature-mode"
  : >"$keychain_dir/com.wasimxyz.sage-local"
  : >"$keychain_dir/com.wasimxyz.sage"
  : >"$keychain_dir/com.wasimxyz.sage-dev"
  : >"$security_log"
  make_dev_db
}

# Later assignments win, so each case overrides only what it needs. SAGE_DATA_DIR
# points at a folder the script must ignore.
run_seed() {
  env \
    HOME="$home" \
    PATH="$stubs:$PATH" \
    TMPDIR="$tmp" \
    SAGE_DATA_DIR="$elsewhere" \
    STUB_SECURITY_LOG="$security_log" \
    STUB_KEYCHAIN_DIR="$keychain_dir" \
    STUB_VAR="$var" \
    STUB_LSOF_PIDS= \
    STUB_LSOF_PORTS= \
    YES= \
    "$@" sh "$script" </dev/null 2>&1
}

# Everything but Sage Local's own files: the folder names and the checksums of
# every file. The dev journal, the installed Sage's data and web storage, and
# the folder SAGE_DATA_DIR names must come out of a run unchanged. A -shm file
# is left out, because reading an open journal can write to it.
others() {
  (
    cd "$work"
    find home var elsewhere -type d | grep -v 'sage-local' | sort
    find home var elsewhere -type f ! -path '*sage-local*' ! -name '*-shm' -exec cksum {} + | sort
  )
}

expect_others_untouched() {
  [ "$(others)" = "$others_before" ] || fail "$1: expected the other apps' files to stay as they were"
  if [ -e "$dev_reference" ]; then
    cmp -s "$dev_data/app.db" "$dev_reference" || fail "$1: expected the dev journal to stay as it was"
  fi
  grep -q 'com.wasimxyz.sage-dev' "$security_log" && fail "$1: expected no Keychain call for the dev app"
  [ -e "$keychain_dir/com.wasimxyz.sage" ] || fail "$1: expected the installed Sage's Keychain item to stay"
  [ -e "$keychain_dir/com.wasimxyz.sage-dev" ] || fail "$1: expected the dev Keychain item to stay"
  if grep -E 'delete-generic-password -s com\.wasimxyz\.sage( |$)' "$security_log" >/dev/null; then
    fail "$1: expected no delete of the installed Sage's Keychain item"
  fi
}

# Sage Local's data, as seed left it.
expect_local_untouched() {
  [ "$(cat "$local_data/app.db")" = old ] || fail "$1: expected Sage Local's database to stay"
  [ -e "$local_data/eve/.eve/.workflow-data/world.db" ] || fail "$1: expected Sage Local's Chat sessions to stay"
  [ -e "$local_data/ollama/note" ] || fail "$1: expected Sage Local's ollama folder to stay"
  [ -e "$home/Library/WebKit/com.wasimxyz.sage-local/local" ] || fail "$1: expected Sage Local's web storage to stay"
  [ -e "$keychain_dir/com.wasimxyz.sage-local" ] || fail "$1: expected Sage Local's Keychain item to stay"
  if grep -q delete-generic-password "$security_log"; then
    fail "$1: expected no Keychain delete"
  fi
  expect_others_untouched "$1"
}

# Each case starts from a fresh seed, then runs SETUP to change it. A refusal
# exits non-zero, says why, and changes nothing.
no_setup() {
  :
}

expect_refusal() {
  label=$1
  setup=$2
  shift 2
  seed
  "$setup"
  others_before=$(others)
  if out=$(run_seed "$@"); then
    fail "$label: expected the script to refuse, got: $out"
  fi
  expect_local_untouched "$label"
  [ -z "$(ls "$tmp")" ] || fail "$label: expected the scratch folder to be removed"
}

expect_refusal_says() {
  case "$out" in
    *"$1"*) ;;
    *) fail "$label: expected the refusal to say '$1', got: $out" ;;
  esac
}

expect_refusal "no terminal" no_setup
expect_refusal_says "YES=1"

expect_refusal "database open" no_setup STUB_LSOF_PIDS=999999
expect_refusal_says "process 999999 (Sage)"
expect_refusal_says "Quit Sage Local"

expect_refusal "chat port busy" no_setup STUB_LSOF_PORTS=2002 YES=1
expect_refusal_says "Port 2002 is in use"
expect_refusal_says "Quit Sage Local"

expect_refusal "ollama port busy" no_setup STUB_LSOF_PORTS=11437 YES=1
expect_refusal_says "Port 11437 is in use"

remove_dev_journal() {
  rm -f "$dev_data/app.db" "$dev_reference"
}
expect_refusal "no dev journal" remove_dev_journal YES=1
expect_refusal_says "make seed-dev"

# A dev journal that is not a database stops the run before anything goes.
break_dev_journal() {
  echo "not a database" >"$dev_data/app.db"
  cp "$dev_data/app.db" "$dev_reference"
}
expect_refusal "broken dev journal" break_dev_journal YES=1

# Encryption with only a recovery key: Touch ID's key stays with the dev app.
recovery_key_only() {
  make_dev_db "INSERT INTO app_setting (key, value) VALUES ('enc.enabled', 'true'), ('enc.recovery_kdf', '{}'), ('enc.recovery_wrapped_key', 'abc');"
}
expect_refusal "encrypted with no password" recovery_key_only YES=1
expect_refusal_says "recovery key"

# The dev app's ports are not Sage Local's, so a running make dev and a
# running installed Sage are no reason to stop.
seed
others_before=$(others)
out=$(run_seed YES=1 STUB_LSOF_PORTS="2000 11436 2001 11435") ||
  fail "expected a run beside make dev and the installed Sage to succeed, got: $out"
expect_others_untouched "beside the others"

# The dev journal copies after the dev app has quit.
seed
close_dev_db
others_before=$(others)
out=$(run_seed YES=1) || fail "expected the journal of a closed dev app to copy, got: $out"
[ "$(sqlite3 "$local_data/app.db" 'SELECT count(*) FROM chat_conversation;')" = 3 ] ||
  fail "expected the copy to hold the closed dev app's chats"
expect_others_untouched "dev app closed"

# While the dev app is open, the copy also holds what is only in the -wal file.
seed
open_dev_db
[ -s "$dev_data/app.db-wal" ] || fail "expected the open dev journal to have a -wal file"
others_before=$(others)
out=$(run_seed YES=1) || fail "expected the journal of an open dev app to copy, got: $out"
[ "$(sqlite3 "$local_data/app.db" 'SELECT count(*) FROM chat_conversation;')" = 4 ] ||
  fail "expected the copy to hold the row in the -wal file"
expect_others_untouched "dev app open"

# A password slot opens the copy, so that journal copies.
seed
make_dev_db "INSERT INTO app_setting (key, value) VALUES ('enc.enabled', 'true'), ('enc.kdf', '{}'), ('enc.wrapped_key', 'abc'), ('enc.recovery_kdf', '{}'), ('enc.recovery_wrapped_key', 'abc'), ('lock.password_hash', 'hash');"
others_before=$(others)
out=$(run_seed YES=1) || fail "expected an encrypted journal with a password to copy, got: $out"
[ "$(sqlite3 "$local_data/app.db" "SELECT value FROM app_setting WHERE key = 'enc.enabled';")" = true ] ||
  fail "expected the copy to keep its encryption settings"
expect_others_untouched "encrypted with a password"

# An encrypted copy with Touch ID on comes over with Touch ID off, because an
# old Touch ID key could still be in Sage Local's data protection keychain.
seed
make_dev_db "INSERT INTO app_setting (key, value) VALUES ('enc.enabled', 'true'), ('enc.kdf', '{}'), ('enc.wrapped_key', 'abc'), ('lock.password_hash', 'hash'), ('lock.touch_id', 'true');"
others_before=$(others)
out=$(run_seed YES=1) || fail "expected an encrypted journal with Touch ID on to copy, got: $out"
[ "$(sqlite3 "$local_data/app.db" "SELECT value FROM app_setting WHERE key = 'lock.touch_id';")" = false ] ||
  fail "expected Touch ID to be off in the copy"
[ "$(sqlite3 "$local_data/app.db" "SELECT value FROM app_setting WHERE key = 'lock.password_hash';")" = hash ] ||
  fail "expected the copy to keep its password"
case "$out" in
  *"Touch ID is off in the copy"*) ;;
  *) fail "expected the run to say Touch ID is off in the copy, got: $out" ;;
esac
expect_others_untouched "encrypted with Touch ID"

# Without encryption, Touch ID reads no key, so it stays on.
seed
make_dev_db "INSERT INTO app_setting (key, value) VALUES ('lock.touch_id', 'true');"
others_before=$(others)
out=$(run_seed YES=1) || fail "expected a journal with Touch ID and no encryption to copy, got: $out"
[ "$(sqlite3 "$local_data/app.db" "SELECT value FROM app_setting WHERE key = 'lock.touch_id';")" = true ] ||
  fail "expected Touch ID to stay on in a copy with no encryption"
case "$out" in
  *"Touch ID is off"*) fail "expected no Touch ID line for a copy with no encryption, got: $out" ;;
esac
expect_others_untouched "Touch ID with no encryption"

# Encryption with no complete slot counts as off, as it does in the vault.
seed
make_dev_db "INSERT INTO app_setting (key, value) VALUES ('enc.enabled', 'true');"
others_before=$(others)
out=$(run_seed YES=1) || fail "expected a journal with encryption on but no slot to copy, got: $out"

# The run that replaces everything.
seed
others_before=$(others)
out=$(run_seed YES=1) || fail "expected YES=1 to replace Sage Local's data, got: $out"
case "$out" in
  *"$local_data"*"Keychain item journal-data-key (com.wasimxyz.sage-local)"*) ;;
  *) fail "expected the run to list Sage Local's data dir and Keychain item, got: $out" ;;
esac
for gone in \
  "$local_data/eve" \
  "$local_data/State" \
  "$local_data/ollama" \
  "$home/Library/WebKit/com.wasimxyz.sage-local" \
  "$home/Library/Caches/com.wasimxyz.sage-local" \
  "$home/Library/HTTPStorages/com.wasimxyz.sage-local.binarycookies" \
  "$var/C/com.wasimxyz.sage-local" \
  "$var/T/com.wasimxyz.sage-local" \
  "$keychain_dir/com.wasimxyz.sage-local"
do
  [ ! -e "$gone" ] || fail "expected the run to delete $gone"
done
expect_others_untouched "replace"
[ "$(sqlite3 "$local_data/app.db" 'PRAGMA quick_check;')" = ok ] ||
  fail "expected a copy that passes its check"
[ "$(sqlite3 "$local_data/app.db" 'SELECT count(*) FROM chat_conversation;')" = 3 ] ||
  fail "expected the copy to hold the dev chats"
[ "$(sqlite3 "$local_data/app.db" 'SELECT count(*) FROM chat_conversation WHERE eve_session_id IS NOT NULL;')" = 0 ] ||
  fail "expected the copy to hold no Chat session ids"
[ "$(sqlite3 "$dev_data/app.db" 'SELECT count(*) FROM chat_conversation WHERE eve_session_id IS NOT NULL;')" = 2 ] ||
  fail "expected the dev journal to keep its Chat session ids"
[ "$(cat "$local_data/.memory-feature-mode")" = on ] ||
  fail "expected the copy to carry the dev memory marker"
[ "$(ls "$local_data" | sort | tr '\n' ' ')" = "app.db " ] ||
  fail "expected the copy to be the only visible file in Sage Local's data dir, got: $(ls "$local_data")"
[ -z "$(ls "$tmp")" ] || fail "expected the scratch folder to be removed"
[ "$(grep -c delete-generic-password "$security_log")" = 1 ] ||
  fail "expected one Keychain delete, got: $(cat "$security_log")"
grep -qx "delete-generic-password -s com.wasimxyz.sage-local -a journal-data-key" "$security_log" ||
  fail "expected the run to delete only Sage Local's Keychain item, got: $(cat "$security_log")"
if grep -E ' -(w|g)( |$)' "$security_log" >/dev/null; then
  fail "expected no Keychain call that reads the secret, got: $(cat "$security_log")"
fi

# Run it again: Sage Local's data is now the copy, and there is no Keychain
# item left to delete.
: >"$security_log"
others_before=$(others)
out=$(run_seed YES=1) || fail "expected a second run to succeed, got: $out"
[ "$(sqlite3 "$local_data/app.db" 'SELECT count(*) FROM chat_conversation;')" = 3 ] ||
  fail "expected the second run to leave the dev chats in the copy"
if grep -q delete-generic-password "$security_log"; then
  fail "expected the second run to skip the Keychain delete"
fi
expect_others_untouched "second run"

# A Mac with no Sage Local data has nothing to delete, so there is nothing to
# confirm and no terminal is needed.
seed
rm -rf "$local_data" "$home/Library/WebKit/com.wasimxyz.sage-local" \
  "$home/Library/Caches/com.wasimxyz.sage-local" \
  "$home/Library/HTTPStorages/com.wasimxyz.sage-local.binarycookies" \
  "$var/C/com.wasimxyz.sage-local" "$var/T/com.wasimxyz.sage-local" \
  "$keychain_dir/com.wasimxyz.sage-local"
others_before=$(others)
out=$(run_seed) || fail "expected a first run with nothing to replace to succeed, got: $out"
[ -f "$local_data/app.db" ] || fail "expected the first run to make Sage Local's journal"
if grep -q delete-generic-password "$security_log"; then
  fail "expected no Keychain delete when there is no item"
fi
expect_others_untouched "first run"

echo "seed-local: ok"
