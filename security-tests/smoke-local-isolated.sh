#!/bin/sh
# make smoke-local launches a packaged Sage several times, once after a force
# quit. That Sage must never open a journal of yours, share web storage with
# your app or Sage Local, touch the Keychain, or download a model, and neither
# its automation build nor anything it starts may outlive the run. It copies
# the Sage Local that make package-local built, and never changes it.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
runner="$root/scripts/smoke-local.sh"
driver="$root/agent/scripts/smoke-local.ts"

fail() {
  echo "$1" >&2
  exit 1
}

[ -f "$runner" ] || fail "missing scripts/smoke-local.sh"
[ -f "$driver" ] || fail "missing agent/scripts/smoke-local.ts"

# The script without its comments, each line trimmed.
code=$(grep -v '^[[:space:]]*#' "$runner" | sed 's/^[[:space:]]*//')
code_has() {
  printf '%s\n' "$code" | grep -Fq -- "$1"
}
line_of() {
  printf '%s\n' "$code" | grep -nF -- "$1" | head -n 1 | cut -d: -f1
}
before() {
  first=$(line_of "$1")
  second=$(line_of "$2")
  [ -n "$first" ] && [ -n "$second" ] && [ "$first" -lt "$second" ]
}

# Packaged mode opens the journal of the app's bundle id unless SAGE_DATA_DIR
# names another folder. Every launch goes through start_sage, which refuses a
# journal outside the scratch folder.
code_has 'work=$(mktemp -d' ||
  fail "scripts/smoke-local.sh does not make a fresh scratch folder."
code_has 'SAGE_DATA_DIR="$journal"' ||
  fail "scripts/smoke-local.sh does not start Sage with SAGE_DATA_DIR set."
printf '%s\n' "$code" | grep -A 2 -F 'case $journal in' | grep -Fxq '"$work"/?*) ;;' ||
  fail "start_sage does not refuse a journal outside the scratch folder."
[ "$(printf '%s\n' "$code" | grep -cF '"$app/Contents/MacOS/Sage" >"$run_dir/sage.log"')" -eq 1 ] ||
  fail "scripts/smoke-local.sh does not start Sage from one place."
if printf '%s\n' "$code" | grep -E '^start_sage ' | grep -Fv '"$work/' | grep -q .; then
  fail "scripts/smoke-local.sh starts Sage on a journal that is not in the scratch folder."
fi
for name in NATIVE_SDK_MODE NATIVE_SDK_FRONTEND_URL SAGE_EMBED_MODEL SAGE_SUMMARY_MODEL SAGE_EVAL_OLLAMA_PORT; do
  code_has "-u $name" || fail "scripts/smoke-local.sh does not unset $name."
done

# No launch shows a window. An automation build reads SAGE_EVAL_HIDE_WINDOW. The
# app as built gets a library instead, the script checks that macOS loaded it,
# and no later launch does.
code_has 'SAGE_EVAL_HIDE_WINDOW=1 ${hide_library:+"DYLD_INSERT_LIBRARIES=$hide_library"}' ||
  fail "start_sage does not hide Sage's window."
before 'hide_library="$work/hide-window.dylib"' 'start_sage as-built' ||
  fail "scripts/smoke-local.sh does not hide the window of the app as built."
printf '%s\n' "$code" | grep -A 1 '^start_sage as-built ' |
  grep -Fxq 'wait_for 10 grep -Fqx "hide-window: on" "$run_dir/sage.log" ||' ||
  fail "scripts/smoke-local.sh does not check that the window is hidden."
after_as_built=$(printf '%s\n' "$code" | sed -n '/^start_sage as-built /,/^start_sage first /p')
printf '%s\n' "$after_as_built" | grep -Fxq 'hide_library=""' ||
  fail "scripts/smoke-local.sh loads the window library into the automation build too."
before 'plutil -replace LSUIElement -bool true "$app/Contents/Info.plist"' 'sh "$root/scripts/sign-app.sh" "$app"' ||
  fail "scripts/smoke-local.sh does not keep the copy out of the Dock."
# Only the copy may let macOS load a library into Sage. A release that did would
# let any program on the Mac run code inside it.
printf '%s\n' "$after_as_built" | grep -Fxq 'sh "$root/scripts/sign-app.sh" "$app"' ||
  fail "scripts/smoke-local.sh does not sign the copy again after the first launch."
if grep -rFq 'allow-dyld-environment-variables' "$root/scripts/entitlements" "$root/scripts/sign-app.sh"; then
  fail "A signed Sage would let the launch environment load a library into it."
fi

# A bundle id of its own keeps the copy's web storage out of your app's and out
# of Sage Local's. It is set before the copy is signed.
code_has 'smoke_bundle_id="com.wasimxyz.sage-local.smoke"' ||
  fail "scripts/smoke-local.sh does not give the copy its own bundle id."
before 'Set :CFBundleIdentifier $smoke_bundle_id' 'sh "$root/scripts/sign-app.sh" "$app"' ||
  fail "scripts/smoke-local.sh does not set the bundle id before it signs the copy."
before 'sh "$root/scripts/sign-app.sh" "$app"' 'start_sage as-built' ||
  fail "scripts/smoke-local.sh starts the copy before it signs it."
if printf '%s\n' "$code" | grep -E 'com\.wasimxyz\.sage(-local)?(["/. ]|$)' |
  grep -Fxv 'smoke_bundle_id="com.wasimxyz.sage-local.smoke"' | grep -q .; then
  fail "scripts/smoke-local.sh names your app's or Sage Local's data."
fi
dev_folder_line='dev_data_dir="$HOME/Library/Application Support/com.wasimxyz.sage-dev"'
if printf '%s\n' "$code" | grep -F 'Library/' | grep -Fv '$smoke_bundle_id' |
  grep -Fxv "$dev_folder_line" | grep -q .; then
  fail "scripts/smoke-local.sh names a ~/Library folder that is not the copy's or the dev app's."
fi

# The app make package-local built is checked and copied, and nothing else.
if printf '%s\n' "$code" | grep -F '$local_app' |
  grep -Fxv '[ -x "$local_app/Contents/MacOS/Sage" ] ||' |
  grep -Fxv 'codesign --verify --deep --strict "$local_app" ||' |
  grep -Fxv 'cp -Rc "$local_app" "$app"' | grep -q .; then
  fail "scripts/smoke-local.sh does more with Sage Local.app than check and copy it."
fi
before 'codesign --verify --deep --strict "$local_app"' 'cp -Rc "$local_app" "$app"' ||
  fail "scripts/smoke-local.sh does not check Sage Local.app's signature before it signs a copy."
if printf '%s\n' "$code" | grep -F 'zig-out/' |
  grep -Fxv 'local_app="$root/zig-out/local/Sage Local.app"' |
  grep -Fxv 'build="$root/zig-out/smoke-build"' | grep -q .; then
  fail "scripts/smoke-local.sh names a build folder that is not its own."
fi
code_has 'native build -Dinstall-prefix="$build" -Dlocal=true -Dautomation=true' ||
  fail "scripts/smoke-local.sh does not install the automation build under \$build."

# The dev journal is only read: a read-only backup of app.db, under the name
# $dev_source, and a copy of the memory marker, both into the scratch folder.
if printf '%s\n' "$code" | grep -E '\$(dev_data_dir|dev_db)' |
  grep -Fxv 'dev_db="$dev_data_dir/app.db"' |
  grep -Fxv 'if [ ! -f "$dev_db" ]; then' |
  grep -Fxv 'dev_source=$dev_db' |
  grep -Fxv 'if [ ! -e "$dev_db-wal" ]; then' |
  grep -Fxv 'dev_source="file:$(printf '"'%s'"' "$dev_db" | sed '"'s/%/%25/g; s/?/%3f/g; s/#/%23/g'"')?immutable=1"' |
  grep -Fxv 'if [ -f "$dev_data_dir/.memory-feature-mode" ]; then' |
  grep -Fxv 'cp "$dev_data_dir/.memory-feature-mode" "$work/journal-content/.memory-feature-mode"' |
  grep -q .; then
  fail "scripts/smoke-local.sh does more with the dev journal than read it."
fi
if printf '%s\n' "$code" | grep -F 'content_db=' |
  grep -Fxv 'content_db="$work/journal-content/app.db"' | grep -q .; then
  fail "scripts/smoke-local.sh keeps the dev journal's copy outside the scratch folder."
fi
if printf '%s\n' "$code" | grep -F 'sqlite3 ' | grep -Fv 'for cmd in' |
  grep -Fxv "if ! sqlite3 -readonly \"\$dev_source\" \".backup '\$content_db'\"; then" |
  grep -Fv 'sqlite3 -readonly "$journal/app.db"' |
  grep -Fv 'sqlite3 "$content_db"' | grep -q .; then
  fail "scripts/smoke-local.sh runs sqlite3 on a database that is not in the scratch folder."
fi

# It deletes only the copy's storage, the scratch folder, and its build, after
# it stops what the copy started. It signals only the Sage it started.
if printf '%s\n' "$code" | grep -F 'rm -' | grep -Fv '$smoke_bundle_id' |
  grep -Fxv 'rm -rf "$work"' | grep -Fxv 'rm -rf "$build"' | grep -q .; then
  fail "scripts/smoke-local.sh deletes something that is not the copy's."
fi
cleanup=$(sed -n '/^cleanup() {/,/^}/p' "$runner")
stop_line=$(printf '%s\n' "$cleanup" | grep -nFx '  stop_copy_processes "$app"' | cut -d: -f1)
build_rm_line=$(printf '%s\n' "$cleanup" | grep -nFx '  rm -rf "$build"' | cut -d: -f1)
[ -n "$stop_line" ] && [ -n "$build_rm_line" ] && [ "$stop_line" -lt "$build_rm_line" ] ||
  fail "scripts/smoke-local.sh does not stop what the copy started before it deletes the build."
code_has 'trap cleanup EXIT' ||
  fail "scripts/smoke-local.sh does not clean up on the way out."
if printf '%s\n' "$code" | grep -Eo '(^|[^[:alnum:]_])kill [^;&|]*' |
  sed -e 's/^[^k]*//' -e 's/ 2>.*//' -e 's/ *$//' | grep -v '^kill -0 ' |
  grep -Fxv 'kill "$sage_pid"' | grep -Fxv 'kill -KILL "$sage_pid"' | grep -q .; then
  fail "scripts/smoke-local.sh signals a process other than the Sage it started."
fi
if printf '%s\n' "$code" | grep -Eq '(^|[^[:alnum:]_])(pkill|killall|security) '; then
  fail "scripts/smoke-local.sh picks processes by name or calls security."
fi

# The driver may not turn a lock or encryption off, ask for Touch ID, open a
# file dialog, use the microphone, delete anything, or fill or empty the
# ~/.ollama every Sage shares.
for forbidden in journal.delete journal.export journal.import app.export app.import chat.delete data. \
  lock.disable lock.removePassword lock.setTouchId lock.unlockTouchId \
  encryption.disable encryption.newRecoveryKey encryption.saveRecoveryKey \
  ollama.pull ollama.delete dictation.start dictation.downloadModel dictation.openSettings \
  dream.switchEmbedModel settings.saveModels; do
  if grep -Fq "\"$forbidden" "$driver"; then
    fail "agent/scripts/smoke-local.ts names $forbidden."
  fi
done
# Every command goes through send, which checks the list, except journal.save,
# which automation.ts sends for it.
[ "$(grep -c 'callBridge(' "$driver")" -eq 1 ] ||
  fail "agent/scripts/smoke-local.ts calls the bridge from more than one place."
grep -Fq 'if (!(allowedBridgeCommands as readonly string[]).includes(command)) {' "$driver" ||
  fail "agent/scripts/smoke-local.ts does not check a command against its list."

echo "smoke-local-isolated tests passed"
