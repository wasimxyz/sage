#!/bin/sh
# Launch a copy of Sage Local on scratch journals and check that the packaged
# app works as a whole: the page loads, the bundled Ollama and Chat start from
# inside the app, the journal survives a relaunch and a force quit, and a quit
# leaves nothing running. `make smoke-local` builds Sage Local, then runs this.
#
# The first launch runs the app as built. The rest swap in a core with
# automation on, because the app make package-local builds cannot be driven.
# No launch shows a window.
#
# No journal of yours is opened. Every launch gets a SAGE_DATA_DIR inside a
# fresh scratch folder, and the copy has a bundle id of its own, so its web
# storage is apart too. The dev journal is only read, for one launch on a copy
# of it. The run never downloads a model.
#
# CHAT=1 also sends one Chat message, and DREAM=1 also runs Dream on one entry.
# With SAGE_SIGN_IDENTITY set, the copy is signed with that Developer ID.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
local_app="$root/zig-out/local/Sage Local.app"
build="$root/zig-out/smoke-build"
app="$build/Sage Local.app"
smoke_bundle_id="com.wasimxyz.sage-local.smoke"
# Sage Local's Ollama and Chat, which the copy uses too.
ollama_port=11437
chat_port=2002
memory="${SAGE_MEMORY:-false}"
optimize="${NATIVE_OPTIMIZE:-ReleaseSafe}"
# The dev app's journal, which make seed-dev fills. Read here, never written.
dev_data_dir="$HOME/Library/Application Support/com.wasimxyz.sage-dev"
dev_db="$dev_data_dir/app.db"

fail() {
  echo "$1" >&2
  exit 1
}

[ "$(uname -s)" = Darwin ] || fail "make smoke-local runs on macOS only."
for cmd in codesign curl lsof native node sqlite3 xcrun; do
  command -v "$cmd" >/dev/null 2>&1 || fail "Missing $cmd."
done
port_taken() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}
for port in "$ollama_port" "$chat_port"; do
  if port_taken "$port"; then
    fail "Port $port is in use. Quit Sage Local, then run make smoke-local again."
  fi
done
# make smoke-local asks for this much before it builds Sage Local.
if [ "${1:-}" = --before-build ]; then
  exit 0
fi
[ -x "$local_app/Contents/MacOS/Sage" ] ||
  fail "There is no Sage Local to test. Run make smoke-local, which builds it first."
ollama_version=$(sed -n 's/^OLLAMA_VERSION="\(.*\)"$/\1/p' "$root/scripts/fetch-ollama.sh")
[ -n "$ollama_version" ] || fail "Could not read the Ollama version from scripts/fetch-ollama.sh."

work=""
run_dir=""
sage_pid=""
# A library for start_sage to load into Sage. Only the first launch sets it.
hide_library=""

# The copy's web storage and caches, kept by macOS under its own bundle id.
# Clearing them before and after each run keeps runs the same.
clear_copy_storage() {
  rm -rf "$HOME/Library/WebKit/$smoke_bundle_id" \
    "$HOME/Library/Caches/$smoke_bundle_id" \
    "$HOME/Library/HTTPStorages/$smoke_bundle_id" \
    "$HOME/Library/HTTPStorages/$smoke_bundle_id.binarycookies"
  # WebKit, its helpers, and Metal also keep folders under the per-user cache
  # and temp folders in /var/folders.
  for user_dir in "$(getconf DARWIN_USER_CACHE_DIR 2>/dev/null || true)" \
    "$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null || true)"; do
    case $user_dir in
      /*/)
        rm -rf "$user_dir$smoke_bundle_id"
        # macOS keeps the helpers' folders in the temp folder, which are empty.
        rm -rf "$user_dir"com.apple.WebKit.*+"$smoke_bundle_id" 2>/dev/null || true
        ;;
    esac
  done
}

. "$root/scripts/stop-copy-processes.sh"

# End the Sage that is still running, by force when it has not quit after 10
# seconds. A Sage that hangs never answers the first signal.
end_sage() {
  [ -n "$sage_pid" ] || return 0
  kill "$sage_pid" 2>/dev/null || true
  waited=0
  while kill -0 "$sage_pid" 2>/dev/null; do
    waited=$((waited + 1))
    if [ "$waited" -gt 50 ]; then
      kill -KILL "$sage_pid" 2>/dev/null || true
      break
    fi
    sleep 0.2
  done
  wait "$sage_pid" 2>/dev/null || true
  sage_pid=""
}

cleanup() {
  status=$?
  trap - EXIT INT TERM
  end_sage
  stop_copy_processes "$app"
  if [ "$status" -ne 0 ] && [ -n "$run_dir" ] && [ -f "$run_dir/sage.log" ]; then
    echo "Sage log:" >&2
    tail -n 40 "$run_dir/sage.log" >&2 || true
  fi
  if [ -n "$work" ]; then
    rm -rf "$work"
  fi
  rm -rf "$build"
  clear_copy_storage
  if [ "$status" -ne 0 ]; then
    echo "The Sage Local smoke test failed." >&2
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

work=$(mktemp -d "${TMPDIR:-/tmp}/sage-smoke.XXXXXX")
# Packaged Sage opens a real journal when SAGE_DATA_DIR is empty, so stop
# unless mktemp made a folder.
if [ -z "$work" ] || [ ! -d "$work" ]; then
  fail "Could not make a scratch folder for the journals."
fi
results="$work/results"
: >"$results"

pass() {
  echo "  ok    $1"
  echo ok >>"$results"
}

skip() {
  echo "  skip  $1"
  echo skip >>"$results"
}

# Run a command until it succeeds, for up to $1 seconds. It gives up early
# when Sage is not running.
wait_for() {
  tries=$(($1 * 5))
  shift
  until "$@"; do
    tries=$((tries - 1))
    [ "$tries" -gt 0 ] || return 1
    kill -0 "$sage_pid" 2>/dev/null || return 1
    sleep 0.2
  done
}

# Start the copy on the journal at $2, and keep its logs under the name $1.
# The automation server uses the folder Sage starts in. An automation build
# opens no window with SAGE_EVAL_HIDE_WINDOW. The app as built ignores that, so
# it gets $hide_library.
start_sage() {
  run_dir="$work/$1"
  journal=$2
  case $journal in
    "$work"/?*) ;;
    *) fail "Not starting Sage on a journal outside the scratch folder." ;;
  esac
  mkdir -p "$run_dir/logs" "$journal"
  (
    cd "$run_dir"
    exec env -u NATIVE_SDK_MODE -u NATIVE_SDK_FRONTEND_URL -u SAGE_OLLAMA_PATH \
      -u SAGE_SPEECH_LIB_PATH -u SAGE_DEV_EVE_WORKFLOW_DIR \
      -u SAGE_EMBED_MODEL -u SAGE_SUMMARY_MODEL \
      -u SAGE_EVAL_OLLAMA_PORT -u SAGE_EVAL_DREAM_PROMPTS \
      SAGE_DATA_DIR="$journal" NATIVE_SDK_LOG_DIR="$run_dir/logs" \
      SAGE_EVAL_HIDE_WINDOW=1 ${hide_library:+"DYLD_INSERT_LIBRARIES=$hide_library"} \
      "$app/Contents/MacOS/Sage" >"$run_dir/sage.log" 2>&1
  ) &
  sage_pid=$!
}

# Run one stage of the bridge checks in agent/scripts/smoke-local.ts.
drive() {
  wait_for 60 [ -d "$run_dir/.zig-cache/native-sdk-automation" ] ||
    fail "Sage did not create its automation folder."
  SAGE_AUTOMATION_CWD="$run_dir" SAGE_SMOKE_JOURNAL="$journal" \
    SAGE_SMOKE_RESULTS="$results" SAGE_SMOKE_STATE="$work/state.json" \
    CHAT="${CHAT:-}" DREAM="${DREAM:-}" \
    node --experimental-strip-types "$root/agent/scripts/smoke-local.ts" "$1"
}

# The id of the one process listening on a port. Nothing when there is none,
# or more than one.
listener_on() {
  found=$(lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u)
  case $found in
    '' | *[!0-9]*) return 1 ;;
  esac
  echo "$found"
}

# True when a program inside the copy listens on the port.
copy_listens() {
  owner=$(listener_on "$1") || return 1
  copy_processes "$app" | grep -Fxq "$owner"
}

page_started_setup() {
  [ "$(sqlite3 -readonly "$journal/app.db" \
    "SELECT value FROM app_setting WHERE key = 'onboarding.state';" 2>/dev/null)" = active ]
}

ollama_answers() {
  curl -sf --max-time 2 "http://127.0.0.1:$ollama_port/api/version" 2>/dev/null |
    grep -Fq "\"version\":\"$ollama_version\""
}

chat_answers() {
  curl -sf --max-time 2 "http://127.0.0.1:$chat_port/eve/v1/health" 2>/dev/null |
    grep -Eq '"ok": ?true'
}

nothing_left() {
  [ -z "$(copy_processes "$app")" ] &&
    ! port_taken "$ollama_port" && ! port_taken "$chat_port"
}

# Sage writes what it could not do as an error line, and stays up.
check_log() {
  errors=$(grep -h '^error' "$run_dir/sage.log" || true)
  if [ -n "$errors" ]; then
    fail "Sage logged an error: $errors"
  fi
  pass "Sage logged no error"
}

# Quit the way macOS does: SIGTERM reaches Sage as a normal quit, and Sage ends
# with status 0. A crash on the way out gives another one.
quit_sage() {
  kill "$sage_pid" 2>/dev/null || fail "Sage was no longer running when the test went to quit it."
  waited=0
  while kill -0 "$sage_pid" 2>/dev/null; do
    waited=$((waited + 1))
    [ "$waited" -lt 150 ] || fail "Sage did not quit within 30 seconds."
    sleep 0.2
  done
  quit_status=0
  wait "$sage_pid" 2>/dev/null || quit_status=$?
  sage_pid=""
  [ "$quit_status" -eq 0 ] || fail "Sage did not quit cleanly. It ended with status $quit_status."
  waited=0
  until nothing_left; do
    waited=$((waited + 1))
    [ "$waited" -lt 25 ] || fail "Sage quit and left local AI or Chat running."
    sleep 0.2
  done
  pass "Sage quits, and nothing it started keeps running"
}

echo "The app as built"
# Signing the copy again would hide a broken seal, so check the app
# make package-local built first.
codesign --verify --deep --strict "$local_app" ||
  fail "The seal on Sage Local.app is broken."
pass "the app's signature is intact"

rm -rf "$build"
mkdir -p "$build"
clear_copy_storage
cp -Rc "$local_app" "$app"
# Set before sign-app.sh, because editing the plist after it breaks the seal.
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $smoke_bundle_id" "$app/Contents/Info.plist"
# Without this, macOS puts each launch in the Dock until Sage says otherwise.
plutil -replace LSUIElement -bool true "$app/Contents/Info.plist"
sh "$root/scripts/sign-app.sh" "$app"

hide_library="$work/hide-window.dylib"
xcrun clang -fobjc-arc -dynamiclib -framework AppKit \
  -o "$hide_library" "$root/scripts/smoke-local/hide-window.m"
if [ -n "${SAGE_SIGN_IDENTITY:-}" ]; then
  # The hardened runtime loads the library only when the app allows it and both
  # have the same signer. Only this launch allows it: the copy is signed again
  # below, with the entitlements a release has.
  as_built_entitlements="$work/as-built.plist"
  cp "$root/scripts/entitlements/sage.plist" "$as_built_entitlements"
  /usr/libexec/PlistBuddy \
    -c "Add :com.apple.security.cs.allow-dyld-environment-variables bool true" "$as_built_entitlements"
  codesign --force --timestamp=none --sign "$SAGE_SIGN_IDENTITY" "$hide_library"
  codesign --force --timestamp=none --options runtime \
    --entitlements "$as_built_entitlements" --sign "$SAGE_SIGN_IDENTITY" "$app"
fi
start_sage as-built "$work/journal-as-built"
wait_for 10 grep -Fqx "hide-window: on" "$run_dir/sage.log" ||
  fail "macOS did not load hide-window.m into Sage, so its window may have shown."
wait_for 60 page_started_setup || fail "The page did not load and reach Sage."
pass "the page loads and starts setup on a new journal"
[ "$(sqlite3 -readonly "$journal/app.db" "PRAGMA quick_check;")" = ok ] ||
  fail "The new journal failed its check."
pass "the new journal passes its check"
wait_for 60 copy_listens "$ollama_port" || fail "The app's own Ollama does not listen on $ollama_port."
wait_for 60 ollama_answers || fail "Local AI does not answer as Ollama $ollama_version."
pass "local AI runs from inside the app, on Ollama $ollama_version"
wait_for 60 copy_listens "$chat_port" || fail "The app's own Chat server does not listen on $chat_port."
wait_for 60 chat_answers || fail "Chat does not answer its health check."
pass "Chat runs from inside the app and answers its health check"
quit_sage
check_log
hide_library=""

echo "Building the core with automation on"
cd "$root"
native build -Dinstall-prefix="$build" -Dlocal=true -Dautomation=true \
  -Dmemory="$memory" -Doptimize="$optimize"
cp "$build/bin/Sage" "$app/Contents/MacOS/Sage"
sh "$root/scripts/sign-app.sh" "$app"

echo "A new journal"
start_sage first "$work/journal"
drive first
quit_sage
check_log

echo "The same journal, opened again"
start_sage relaunch "$work/journal"
drive relaunch
check_log
old_ollama=$(listener_on "$ollama_port") || fail "Local AI is not running."
old_chat=$(listener_on "$chat_port") || fail "Chat is not running."

echo "After a force quit"
# Only Sage itself. Ollama keeps running without it, and the next launch has to
# replace it. Chat's server ends by itself when Sage is gone.
kill -KILL "$sage_pid"
wait "$sage_pid" 2>/dev/null || true
sage_pid=""
start_sage recovered "$work/journal"
drive recovered
for port in "$ollama_port" "$chat_port"; do
  copy_listens "$port" || fail "The app does not listen on $port after a force quit."
done
[ "$(listener_on "$ollama_port")" != "$old_ollama" ] && ! kill -0 "$old_ollama" 2>/dev/null ||
  fail "The Ollama from before the force quit is still running."
[ "$(listener_on "$chat_port")" != "$old_chat" ] && ! kill -0 "$old_chat" 2>/dev/null ||
  fail "The Chat server from before the force quit is still running."
pass "new Ollama and Chat servers replace the old ones"
quit_sage
check_log

echo "A copy of the dev journal"
# Why the dev journal cannot be used, or nothing when it can. It takes only
# counts and settings from the copy, never an entry or a chat.
content_problem() {
  if [ ! -f "$dev_db" ]; then
    echo "there is none. make seed-dev makes one"
    return
  fi
  mkdir -p "$work/journal-content"
  content_db="$work/journal-content/app.db"
  # A backup reads one consistent state, even while the dev app is open. After
  # the dev app quits, its write-ahead files are gone, and sqlite3 -readonly
  # cannot open the journal without them. Nothing writes to it then, so it is
  # opened as a file that does not change.
  dev_source=$dev_db
  if [ ! -e "$dev_db-wal" ]; then
    dev_source="file:$(printf '%s' "$dev_db" | sed 's/%/%25/g; s/?/%3f/g; s/#/%23/g')?immutable=1"
  fi
  if ! sqlite3 -readonly "$dev_source" ".backup '$content_db'"; then
    echo "it could not be copied"
    return
  fi
  if [ "$(sqlite3 "$content_db" "PRAGMA quick_check;")" != ok ]; then
    echo "the copy of it failed its check"
    return
  fi
  if [ -f "$dev_data_dir/.memory-feature-mode" ]; then
    cp "$dev_data_dir/.memory-feature-mode" "$work/journal-content/.memory-feature-mode"
  fi
  # A Sage built with another memory setting would add or delete memory data.
  want=disabled
  if [ "$memory" = true ]; then
    want=enabled
  fi
  if [ "$(cat "$work/journal-content/.memory-feature-mode" 2>/dev/null)" != "$want" ]; then
    echo "it was made with another SAGE_MEMORY setting"
    return
  fi
  # The migrations are numbered, and SQLite's user_version holds the last one
  # a journal has had. Sage refuses a journal newer than itself.
  newest=$(ls "$root/src/schema" | sed -n 's/^0*\([0-9][0-9]*\)_.*\.sql$/\1/p' | sort -n | tail -n 1)
  if [ "$(sqlite3 "$content_db" "PRAGMA user_version;")" -gt "$newest" ]; then
    echo "a newer Sage has migrated it"
    return
  fi
  locks=$(sqlite3 "$content_db" "SELECT count(*) FROM app_setting WHERE
    (key IN ('enc.enabled', 'lock.touch_id') AND value = 'true')
    OR (key = 'lock.password_hash' AND length(value) > 0);")
  if [ "$locks" -ne 0 ]; then
    echo "it has a lock, and the copy could not open it"
    return
  fi
  content_entries=$(sqlite3 "$content_db" "SELECT count(*) FROM journal_entry;")
  if [ "$content_entries" -eq 0 ]; then
    echo "it has no entries"
  fi
}
problem=$(content_problem)
if [ -n "$problem" ]; then
  skip "the dev journal: $problem"
else
  content_db="$work/journal-content/app.db"
  # A chat with a session resumes it, and the copy's Chat agent has none of the
  # dev app's sessions. Without its setup rows, the copy is a journal from
  # before setup existed, so Sage has to see for itself that it has entries.
  sqlite3 "$content_db" "UPDATE chat_conversation SET eve_session_id = NULL;
    DELETE FROM app_setting WHERE key LIKE 'onboarding.%';"
  content_entries=$(sqlite3 "$content_db" "SELECT count(*) FROM journal_entry;")
  content_chats=$(sqlite3 "$content_db" "SELECT count(*) FROM chat_conversation;")
  export SAGE_SMOKE_ENTRIES="$content_entries" SAGE_SMOKE_CHATS="$content_chats"
  start_sage content "$work/journal-content"
  drive content
  quit_sage
  check_log
fi

passed=$(grep -c '^ok$' "$results" || true)
skipped=$(grep -c '^skip$' "$results" || true)
echo "Sage Local passed the smoke test: $passed checks, $skipped skipped."
