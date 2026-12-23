#!/bin/sh
# make package-local builds Sage Local, a packaged app that runs beside the
# installed Sage and make dev. It must never open your journal, share your
# app's web storage, touch the Keychain item your app keeps, or take a port
# your app or make dev uses. make package is the real app: it never carries
# Memory, and it never reads a Chat address meant for Sage Local.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
makefile="$root/Makefile"
seed_script="$root/scripts/seed-local.sh"
sidecar_zig="$root/src/eve_sidecar.zig"
ollama_zig="$root/src/ollama.zig"
main_zig="$root/src/main.zig"
runner_zig="$root/src/runner.zig"
index_html="$root/frontend/index.html"
tab=$(printf '\t')

fail() {
  echo "$1" >&2
  exit 1
}

code_lines() {
  grep -v '^[[:space:]]*#' "$1"
}

[ -f "$makefile" ] || fail "missing Makefile"
[ -f "$seed_script" ] || fail "missing scripts/seed-local.sh"

# A recipe runs from its target line to the next blank line.
recipe() {
  sed -n "/^$1:/,/^\$/p" "$makefile"
}

package_block=$(recipe package)
local_block=$(recipe package-local)
[ -n "$package_block" ] || fail "Makefile has no package target."
[ -n "$local_block" ] || fail "Makefile has no package-local target."

# Sage Local is built with its own flag, into its own folder, with the Chat
# address its Chat listens on. Every path with the space in it is quoted.
need() {
  printf '%s\n' "$local_block" | grep -Fq -- "$1" ||
    fail "The package-local target does not have: $1"
}
need '-Dlocal=true'
need '-Dinstall-prefix="$(CURDIR)/zig-out/local"'
need 'VITE_SAGE_CHAT_ORIGIN=http://127.0.0.1:2002 npm --prefix frontend run build'
need 'native package --target macos --binary zig-out/local/bin/Sage --output "zig-out/local/Sage Local.app"'
need 'sh scripts/copy-agent-into-app.sh "zig-out/local/Sage Local.app" zig-out/local/lib/libSageSpeech.dylib'
need '/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.wasimxyz.sage-local" "zig-out/local/Sage Local.app/Contents/Info.plist"'
need '/usr/libexec/PlistBuddy -c "Set :CFBundleName Sage Local" "zig-out/local/Sage Local.app/Contents/Info.plist"'
need '/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Sage Local" "zig-out/local/Sage Local.app/Contents/Info.plist"'

# Editing the plist after the copy script signs the app breaks the seal.
sign_line=$(printf '%s\n' "$local_block" | grep -n 'copy-agent-into-app.sh' | head -n 1 | cut -d: -f1)
[ -n "$sign_line" ] || fail "The package-local target does not run copy-agent-into-app.sh."
for key in CFBundleIdentifier CFBundleName CFBundleDisplayName; do
  plist_line=$(printf '%s\n' "$local_block" | grep -n "Set :$key " | head -n 1 | cut -d: -f1)
  [ -n "$plist_line" ] && [ "$plist_line" -lt "$sign_line" ] ||
    fail "The package-local target sets $key after the app is signed, which breaks the seal."
done

# zig-out/bin and zig-out/package hold the real app. Sage Local never writes
# there, and no Makefile line builds with automation on.
if printf '%s\n' "$local_block" | grep -Eq 'zig-out/(bin|package)'; then
  fail "The package-local target writes to zig-out/bin or zig-out/package."
fi
if grep -Fq -- '-Dautomation' "$makefile"; then
  fail "The Makefile builds with -Dautomation."
fi
# The app's path has a space, so it works only inside quotes and never as a
# make target name.
if grep -Eq "^[^#$tab].*Sage Local\.app" "$makefile"; then
  fail "The Makefile names Sage Local.app outside a recipe, where the space splits it."
fi

# make package is the real app. It never reads a Chat address meant for Sage
# Local, and it says that its app opens your journal. It sets the variable
# empty instead of unsetting it: Vite fills an unset one from frontend/.env
# files, but an empty one in the environment wins over them.
printf '%s\n' "$package_block" |
  grep -Fxq "${tab}VITE_SAGE_CHAT_ORIGIN= npm --prefix frontend run build" ||
  fail "The package target does not set VITE_SAGE_CHAT_ORIGIN empty before it builds the frontend."
printf '%s\n' "$package_block" | grep -Fq 'opens your real journal' ||
  fail "The package target does not warn that its app opens your real journal."

# The two recipes are the same steps. Take out what differs on purpose (the
# Memory guard and warning, the Chat address, and the plist edits), turn the
# rest of Sage Local's lines back into the real app's, and the two must match.
# A step added to one and not the other fails here.
same_steps_package=$(printf '%s\n' "$package_block" | sed '1d' |
  grep -Fv 'filter-out false,$(SAGE_MEMORY)' |
  grep -Fv 'npm --prefix frontend run build' |
  grep -Fv '@echo ')
same_steps_local=$(printf '%s\n' "$local_block" | sed '1d' |
  grep -Fv 'npm --prefix frontend run build' |
  grep -Fv '/usr/libexec/PlistBuddy' |
  sed \
    -e 's| -Dlocal=true -Dinstall-prefix="$(CURDIR)/zig-out/local"||' \
    -e 's|--binary zig-out/local/bin/Sage --output "zig-out/local/Sage Local.app"|--binary zig-out/bin/Sage|' \
    -e 's|"zig-out/local/Sage Local.app" zig-out/local/lib/libSageSpeech.dylib|zig-out/package/Sage.app zig-out/lib/libSageSpeech.dylib|')
[ -n "$same_steps_package" ] || fail "Could not read the package steps."
[ "$same_steps_package" = "$same_steps_local" ] || {
  echo "The package and package-local targets have drifted apart." >&2
  echo "package:" >&2
  printf '%s\n' "$same_steps_package" >&2
  echo "package-local, as package:" >&2
  printf '%s\n' "$same_steps_local" >&2
  exit 1
}

# make package refuses a Memory build, and make package-local takes one. The
# guard runs when make expands the recipe, so a dry run shows it. Each run
# starts without the caller's SAGE_MEMORY and make flags, since a run of
# `SAGE_MEMORY=true make test` would otherwise hand them to these.
dry_run() {
  env -u SAGE_MEMORY -u MAKEFLAGS -u MFLAGS -u MAKELEVEL make -C "$root" -n "$@" 2>&1
}
if out=$(dry_run package SAGE_MEMORY=true); then
  fail "make package accepts SAGE_MEMORY=true."
fi
case "$out" in
  *"make package-local"*) ;;
  *) fail "make package refuses SAGE_MEMORY=true without pointing to make package-local, got: $out" ;;
esac
out=$(dry_run package-local SAGE_MEMORY=true) ||
  fail "make package-local refuses SAGE_MEMORY=true, got: $out"
out=$(dry_run package) ||
  fail "make package refuses a default build, got: $out"
out=$(dry_run package SAGE_MEMORY=false) ||
  fail "make package refuses SAGE_MEMORY=false, got: $out"
if out=$(env -u MAKEFLAGS -u MFLAGS -u MAKELEVEL SAGE_MEMORY=true make -C "$root" -n package 2>&1); then
  fail "make package accepts SAGE_MEMORY=true from the environment."
fi

# precommit builds Sage Local, so a pre-commit run never builds the real app.
precommit_block=$(recipe precommit)
printf '%s\n' "$precommit_block" | grep -Fxq "${tab}make package-local" ||
  fail "make precommit does not build package-local."
if printf '%s\n' "$precommit_block" | grep -Eq 'make package( |$)'; then
  fail "make precommit builds the real app."
fi
grep -Eq '^\.PHONY:.* package-local( |$)' "$makefile" || fail "package-local is not in .PHONY."
grep -Eq '^\.PHONY:.* seed-local( |$)' "$makefile" || fail "seed-local is not in .PHONY."
grep -Fq 'sh scripts/seed-local.test.sh' "$makefile" ||
  fail "make test does not run scripts/seed-local.test.sh."
grep -Fq 'sh security-tests/package-local-isolated.sh' "$makefile" ||
  fail "make test does not run this test."

# The ports agree everywhere they are written: Chat on 2002 and Ollama on
# 11437, each from one constant, next to the release app's 2001 and 11435.
grep -Fq 'pub const local_port: u16 = 2002;' "$sidecar_zig" ||
  fail "src/eve_sidecar.zig does not give Sage Local Chat port 2002."
grep -Fq 'pub const release_port: u16 = 2001;' "$sidecar_zig" ||
  fail "src/eve_sidecar.zig does not keep Chat port 2001 for the release app."
grep -Fq 'pub const port: u16 = portFor(build_options.local);' "$sidecar_zig" ||
  fail "src/eve_sidecar.zig does not choose its port from build_options.local."
grep -Fq 'pub const local_port: u16 = 11437;' "$ollama_zig" ||
  fail "src/ollama.zig does not give Sage Local Ollama port 11437."
grep -Fq 'ollama.port = ollama.portForMode(ollama_bundled, build_options.local);' "$main_zig" ||
  fail "src/main.zig does not pick the Ollama port from build_options.local."
grep -Fq 'http://127.0.0.1:2002' "$index_html" ||
  fail "frontend/index.html does not let the page reach Sage Local's Chat."

# Outside its two constants and the tests, eve_sidecar.zig never writes a Chat
# port, so every use (the child's PORT, the session controls, the address the
# page reads, the busy message) follows the one constant. A control sent to
# 2001 from Sage Local would hand its agent token to the installed Sage.
sidecar_code=$(awk '
  /^test "/ { in_test = 1 }
  !in_test && !/^[[:space:]]*\/\// { print }
  /^}/ { in_test = 0 }
' "$sidecar_zig")
if printf '%s\n' "$sidecar_code" | grep -E '\b200[0-9]\b' |
  grep -Fv 'pub const release_port: u16 = 2001;' |
  grep -Fv 'pub const local_port: u16 = 2002;' | grep -q .; then
  fail "src/eve_sidecar.zig writes a Chat port outside release_port and local_port."
fi
for use in \
  'const port_text = std.fmt.comptimePrint("{d}", .{port});' \
  'try child_env.put("NITRO_PORT", port_text);' \
  'try child_env.put("PORT", port_text);' \
  'pub const origin = std.fmt.comptimePrint("http://{s}:{d}", .{ host, port });' \
  'self.fail(.port_busy, port_busy_message);' \
  '.{ session_id, @tagName(control), host, port, token },' \
  'return self.listenerPidOn(port);' \
  'connectToServer(io, pid, port) orelse return false;' \
  'if (!portIsFree(io, port)) {'
do
  printf '%s\n' "$sidecar_code" | grep -Fq "$use" ||
    fail "src/eve_sidecar.zig does not use the one port constant here: $use"
done
if grep -Eq '127\.0\.0\.1:200[12]' "$sidecar_zig" "$main_zig" "$runner_zig"; then
  fail "A Zig file spells out Chat's address."
fi

# Sage Local has its own id, name, and update behavior.
grep -Fq 'const app_id = appId(dev_mode, build_options.local);' "$main_zig" ||
  fail "src/main.zig does not choose its app id with appId."
grep -Fq '.display_name = displayName(build_options.local),' "$main_zig" ||
  fail "src/main.zig does not give the runner Sage Local's display name."
grep -Fq 'if (local) return "com.wasimxyz.sage-local";' "$main_zig" ||
  fail "src/main.zig does not give Sage Local the app id com.wasimxyz.sage-local."
grep -Fq 'return updateFeedText(build_options.local, text);' "$runner_zig" ||
  fail "src/runner.zig does not blank the update feed and key in Sage Local."
grep -Fq 'checksForUpdatesOnStart(app_manifest.updates.check_on_start, build_options.automation, build_options.local)' "$runner_zig" ||
  fail "src/runner.zig checks for updates at launch in Sage Local."
grep -Fq '.update_check_on_start = false,' "$runner_zig" ||
  fail "src/runner.zig lets the host check for updates at launch."
grep -Fq '.update_check_pending = runner.checksForUpdatesAtLaunch(),' "$main_zig" ||
  fail "src/main.zig checks for updates at launch in Sage Local."
if grep -Fq 'sage-local' "$root/app.json"; then
  fail "app.json names Sage Local. The release app's id and name come from it."
fi

# seed-local.sh writes only Sage Local's data. It never names your app's id,
# and it ignores SAGE_DATA_DIR.
if code_lines "$seed_script" | grep -Eq 'com\.wasimxyz\.sage([^-]|$)'; then
  fail "scripts/seed-local.sh names your app's id."
fi
if code_lines "$seed_script" | grep -Fq 'SAGE_DATA_DIR'; then
  fail "scripts/seed-local.sh reads SAGE_DATA_DIR."
fi
# Every folder it names under ~/Library carries Sage Local's id, except the
# dev app's journal folder, which it only reads.
if code_lines "$seed_script" | grep -F 'Library/' | grep -Fv '$local_id' |
  grep -Fxv 'dev_dir="$HOME/Library/Application Support/$dev_id"' | grep -q .; then
  fail "scripts/seed-local.sh names a ~/Library folder that is not Sage Local's or the dev app's."
fi
# The dev journal is only read: a read-only backup of app.db and a copy of the
# memory marker, both into the scratch folder. No other line touches it.
if code_lines "$seed_script" | grep -E '\$(dev_dir|dev_db)' | sed 's/^[[:space:]]*//' |
  grep -Fxv 'dev_db="$dev_dir/app.db"' |
  grep -Fxv '[ -f "$dev_db" ] || fail "There is no dev journal to copy. Run make seed-dev first."' |
  grep -Fxv "sqlite3 -readonly \"\$dev_db\" \".backup '\$stage/app.db'\"" |
  grep -Fxv 'if [ -f "$dev_dir/.memory-feature-mode" ]; then' |
  grep -Fxv 'cp "$dev_dir/.memory-feature-mode" "$stage/.memory-feature-mode"' |
  grep -q .; then
  fail "scripts/seed-local.sh does more with the dev journal than read it."
fi
# Every other sqlite3 call writes only the copy in the scratch folder.
if code_lines "$seed_script" | grep -F 'sqlite3 ' | grep -Fv 'sqlite3 -readonly "$dev_db"' |
  grep -Fv 'sqlite3 "$stage/app.db"' | grep -Fv 'for cmd in' | grep -q .; then
  fail "scripts/seed-local.sh runs sqlite3 on a database that is not the copy."
fi
# The one place that deletes outside the scratch folder checks the name first.
if code_lines "$seed_script" | grep -F 'rm -' | sed 's/^[[:space:]]*//' |
  grep -Fxv 'trap '"'"'rm -rf "$stage"'"'"' EXIT' |
  grep -Fxv '/?*/"$local_id" | /?*/"$local_id.binarycookies") rm -rf -- "$1" ;;' |
  grep -q .; then
  fail "scripts/seed-local.sh deletes something that is not Sage Local's or the scratch folder."
fi
if [ "$(code_lines "$seed_script" | grep -c 'remove_local_path "')" -ne 1 ]; then
  fail "scripts/seed-local.sh deletes from more than one place."
fi
# Keychain: it looks up and deletes Sage Local's item and nothing else, and it
# never asks for the secret.
if code_lines "$seed_script" | grep -E '(^|[^[:alnum:]_-])security ' | sed 's/^[[:space:]]*//' |
  grep -Fxv 'for cmd in getconf lsof mktemp security sqlite3; do' |
  grep -Fxv 'if security find-generic-password -s "$local_id" -a "$keychain_account" >/dev/null 2>&1; then' |
  grep -Fxv 'security delete-generic-password -s "$local_id" -a "$keychain_account" >/dev/null 2>&1 ||' |
  grep -q .; then
  fail "scripts/seed-local.sh calls security for something other than Sage Local's item."
fi
if code_lines "$seed_script" | grep -Eq 'security .* -(w|g)( |$)'; then
  fail "scripts/seed-local.sh reads the Keychain secret."
fi
# It stops while Sage Local runs, before it deletes anything.
refuse_line=$(grep -n 'Quit Sage Local, then run make seed-local again' "$seed_script" | head -n 1 | cut -d: -f1)
delete_line=$(grep -n 'security delete-generic-password' "$seed_script" | head -n 1 | cut -d: -f1)
[ -n "$refuse_line" ] && [ -n "$delete_line" ] && [ "$refuse_line" -lt "$delete_line" ] ||
  fail "scripts/seed-local.sh does not check for a running Sage Local before it deletes."
for port in 11437 2002; do
  grep -Fq "$port" "$seed_script" || fail "scripts/seed-local.sh does not check port $port."
done

echo "package-local-isolated tests passed"
