#!/bin/sh
# smoke-local.sh stops before it builds, launches, or deletes anything when it
# has no Sage Local to test or a port it needs is taken, and before it launches
# anything when Sage Local's signature is broken. Every case runs a copy of the
# script in a fake checkout with a fake HOME, and stubs for every tool it calls,
# so no app opens and the test needs no Mac.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)

fail() {
  echo "$1" >&2
  exit 1
}

work=$(mktemp -d "${TMPDIR:-/tmp}/sage-smoke-local-test.XXXXXX")
trap 'rm -rf "$work"' EXIT

checkout="$work/checkout"
home="$work/home"
stubs="$work/stubs"
tmp="$work/tmp"
calls="$work/calls"
sage="$checkout/zig-out/local/Sage Local.app/Contents/MacOS/Sage"
earlier_build="$checkout/zig-out/smoke-build/from-an-earlier-run"
storage="$home/Library/WebKit/com.wasimxyz.sage-local.smoke/kept"
others="$home/Library/WebKit/com.wasimxyz.sage-local/kept"

mkdir -p "$checkout/scripts" "$stubs"
for file in smoke-local.sh stop-copy-processes.sh fetch-ollama.sh; do
  cp "$root/scripts/$file" "$checkout/scripts/$file"
done
# Tools that must not run in these cases. Each leaves a line if it does.
for tool in curl native node sqlite3; do
  printf '#!/bin/sh\necho "%s $*" >>"%s"\nexit 1\n' "$tool" "$calls" >"$stubs/$tool"
done
cat >"$stubs/uname" <<'STUB'
#!/bin/sh
echo Darwin
STUB
cat >"$stubs/lsof" <<'STUB'
#!/bin/sh
# Something listens on the ports in STUB_LSOF_PORTS.
for arg in "$@"; do
  case $arg in
    -iTCP:*)
      case " ${STUB_LSOF_PORTS:-} " in
        *" ${arg#-iTCP:} "*) echo 4242; exit 0 ;;
      esac
      ;;
  esac
done
exit 1
STUB
cat >"$stubs/codesign" <<'STUB'
#!/bin/sh
# Every signature is broken.
exit 1
STUB
cat >"$stubs/getconf" <<'STUB'
#!/bin/sh
exit 1
STUB
chmod +x "$stubs"/*

reset() {
  rm -rf "$checkout/zig-out" "$home" "$tmp"
  mkdir -p "$(dirname "$sage")" "$(dirname "$earlier_build")" \
    "$(dirname "$storage")" "$(dirname "$others")" "$tmp"
  : >"$calls"
  printf '#!/bin/sh\necho "Sage $*" >>"%s"\n' "$calls" >"$sage"
  chmod +x "$sage"
  : >"$earlier_build"
  : >"$storage"
  : >"$others"
}

# Run the script with the ports in $1 taken, and leave what it said in $out.
run() {
  taken=$1
  shift
  out=$(env PATH="$stubs:$PATH" HOME="$home" TMPDIR="$tmp" \
    STUB_LSOF_PORTS="$taken" sh "$checkout/scripts/smoke-local.sh" "$@" 2>&1)
}
# Run it the same way, and expect it to stop.
refuses() {
  if run "$@"; then
    fail "smoke-local.sh passed when it should have stopped: $out"
  fi
  [ ! -s "$calls" ] || fail "smoke-local.sh went on after it should have stopped: $(cat "$calls")"
  [ -z "$(ls -A "$tmp")" ] || fail "smoke-local.sh left its scratch folder behind."
  [ -e "$others" ] || fail "smoke-local.sh deleted Sage Local's web storage."
}
says() {
  case $out in
    *"$1"*) ;;
    *) fail "smoke-local.sh does not say \"$1\", got: $out" ;;
  esac
}
deleted_nothing() {
  [ -e "$earlier_build" ] && [ -e "$storage" ] ||
    fail "smoke-local.sh deleted something before it checked everything."
}

reset
rm -rf "$checkout/zig-out/local"
refuses ""
says "There is no Sage Local to test. Run make smoke-local, which builds it first."
deleted_nothing

for port in 11437 2002; do
  reset
  refuses "$port"
  says "Port $port is in use. Quit Sage Local, then run make smoke-local again."
  deleted_nothing
  # make smoke-local asks before it builds, so a taken port stops it at once.
  refuses "$port" --before-build
  says "Port $port is in use. Quit Sage Local, then run make smoke-local again."
done

reset
rm -rf "$checkout/zig-out/local"
run "" --before-build || fail "smoke-local.sh --before-build stops with both ports free: $out"
[ ! -s "$calls" ] || fail "smoke-local.sh --before-build ran $(cat "$calls")"
deleted_nothing

reset
refuses ""
says "The seal on Sage Local.app is broken."
says "The Sage Local smoke test failed."
[ -x "$sage" ] || fail "smoke-local.sh changed the Sage Local it was testing."

echo "smoke-local tests passed"
