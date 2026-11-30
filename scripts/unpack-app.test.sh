#!/bin/sh
# unpack-app.sh stops on a tar that could make codesign write outside the app
# on the sign runner. Each case packs a small fake app with bsdtar and unpacks
# it into a folder of its own. The cases rely on macOS's bsdtar, so the test
# skips elsewhere.
set -eu

if [ "$(uname -s)" != Darwin ]; then
  echo "unpack-app.test.sh: skipped, it needs macOS"
  exit 0
fi

root=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd)
script="$root/scripts/unpack-app.sh"

fail() {
  echo "$1" >&2
  exit 1
}

work=$(mktemp -d "${TMPDIR:-/tmp}/sage-unpack-app-test.XXXXXX")
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT

# A new app in $work/src/<case>, shaped like the real one: a program, a
# framework's Current link, and node_modules/.bin links that use `..`.
make_app() {
  src="$work/src/$1"
  app="$src/Sage.app"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Frameworks/Lib.framework/Versions/A" "$app/Contents/Resources/agent/node_modules/.bin" "$app/Contents/Resources/agent/node_modules/eve/bin"
  printf '#!/bin/sh\n' >"$app/Contents/MacOS/Sage"
  chmod 755 "$app/Contents/MacOS/Sage"
  printf 'lib\n' >"$app/Contents/Frameworks/Lib.framework/Versions/A/Lib"
  ln -s A "$app/Contents/Frameworks/Lib.framework/Versions/Current"
  printf 'cli\n' >"$app/Contents/Resources/agent/node_modules/eve/bin/eve.js"
  ln -s ../eve/bin/eve.js "$app/Contents/Resources/agent/node_modules/.bin/eve"
  ln -s ../eve/bin/eve.js "$app/Contents/Resources/agent/node_modules/.bin/eve two"
}

# Pack $work/src/<case> into $work/<case>.tar. Extra arguments go to tar.
pack() {
  name="$1"
  shift
  tar -cf "$work/$name.tar" -C "$work/src/$name" "$@"
}

unpack() {
  sh "$script" "$work/$1.tar" "$work/out/$1" 2>"$work/$1.err"
}

expect_refused() {
  name="$1"
  message="$2"
  if unpack "$name"; then
    fail "unpack-app.sh unpacked $name, which it should refuse"
  fi
  grep -qF -- "$message" "$work/$name.err" ||
    fail "unpack-app.sh refused $name without \"$message\": $(cat "$work/$name.err")"
}

outside="$work/outside"
mkdir -p "$outside"

# A real-shaped app unpacks with its links and its executable bit.
make_app good
pack good Sage.app
unpack good || fail "unpack-app.sh refused a good app: $(cat "$work/good.err")"
out="$work/out/good/Sage.app"
[ -x "$out/Contents/MacOS/Sage" ] || fail "unpack-app.sh lost the program's executable bit"
[ "$(readlink "$out/Contents/Resources/agent/node_modules/.bin/eve two")" = ../eve/bin/eve.js ] ||
  fail "unpack-app.sh lost a node_modules/.bin link"
[ "$(readlink "$out/Contents/Frameworks/Lib.framework/Versions/Current")" = A ] ||
  fail "unpack-app.sh lost a framework link"

# A file beside Sage.app.
make_app beside
printf 'x\n' >"$work/src/beside/notarize.sh"
pack beside Sage.app notarize.sh
expect_refused beside "the archive holds files outside Sage.app"
[ ! -e "$work/out/beside" ] || fail "unpack-app.sh unpacked a tar with a file beside Sage.app"

# A path that climbs out of Sage.app. bsdtar refuses it.
make_app climb
printf 'x\n' >"$work/src/climb/evil"
pack climb -s ',^evil$,Sage.app/../evil,' Sage.app evil
expect_refused climb "Path contains '..'"
[ ! -e "$work/out/climb/evil" ] || fail "unpack-app.sh let a path climb out of Sage.app"

# A file written through a link out of the app. bsdtar refuses it unless it
# gets -P.
make_app through
ln -s "$outside" "$work/src/through/Sage.app/out"
printf 'x\n' >"$work/src/through/planted"
pack through -s ',^planted$,Sage.app/out/planted,' Sage.app planted
expect_refused through "Cannot extract through symlink"
[ ! -e "$outside/planted" ] || fail "unpack-app.sh wrote through a link out of Sage.app"

# Sage.app itself is a link to another folder.
mkdir -p "$work/src/app-link"
ln -s "$outside" "$work/src/app-link/Sage.app"
pack app-link Sage.app
expect_refused app-link "Sage.app in the archive is not a folder"

# The signature folder is a link out of the app, by full path and by `..`.
make_app absolute
ln -s "$outside" "$work/src/absolute/Sage.app/Contents/_CodeSignature"
pack absolute Sage.app
expect_refused absolute "Sage.app/Contents/_CodeSignature links outside Sage.app"

make_app relative
ln -s ../../.. "$work/src/relative/Sage.app/Contents/_CodeSignature"
pack relative Sage.app
expect_refused relative "Sage.app/Contents/_CodeSignature links outside Sage.app"

# Two links that each stay in the app on paper, but together lead out of it.
make_app chain
ln -s . "$work/src/chain/Sage.app/here"
ln -s here/.. "$work/src/chain/Sage.app/up"
pack chain Sage.app
expect_refused chain "Sage.app/up links outside Sage.app"

# A link to nothing, which codesign could create outside the app.
make_app dangling
ln -s missing "$work/src/dangling/Sage.app/Contents/CodeResources"
pack dangling Sage.app
expect_refused dangling "Sage.app/Contents/CodeResources links outside Sage.app or to nothing"

[ -z "$(ls -A "$outside")" ] || fail "a case wrote to the folder outside the app"

echo "unpack-app.test.sh: passed"
