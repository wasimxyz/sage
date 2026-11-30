#!/bin/sh
# sign-app.sh sorts every Mach-O file before it signs, in ad hoc builds too, so
# a program it does not know stops `make package-local` long before a release.
# Each case runs on a fake app with small programs built by cc, and a stub
# codesign that only logs, so the test never signs anything or opens the
# keychain. It needs macOS, so it skips elsewhere.
set -eu

if [ "$(uname -s)" != Darwin ]; then
  echo "sign-app.test.sh: skipped, it needs macOS"
  exit 0
fi

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
script="$root/scripts/sign-app.sh"

fail() {
  echo "$1" >&2
  exit 1
}

work=$(mktemp -d "${TMPDIR:-/tmp}/sage-sign-app-test.XXXXXX")
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT

stubs="$work/stubs"
log="$work/codesign.log"
mkdir -p "$stubs"
cat >"$stubs/codesign" <<'EOF'
#!/bin/sh
echo "codesign $*" >>"$STUB_CODESIGN_LOG"
EOF
chmod +x "$stubs/codesign"

printf 'int main(void) { return 0; }\n' >"$work/program.c"
printf 'int sage_test(void) { return 0; }\n' >"$work/library.c"
cc -o "$work/program" "$work/program.c"
cc -dynamiclib -o "$work/library.dylib" "$work/library.c"

# A new app with the main program, Node, Ollama, and a library. The space in
# the name matches Sage Local's.
make_app() {
  app="$work/$1/Sage Test.app"
  contents="$app/Contents"
  mkdir -p "$contents/MacOS" "$contents/Frameworks" "$contents/Resources/node/bin" "$contents/Resources/ollama"
  cat >"$contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>Sage</string>
  <key>CFBundleIdentifier</key>
  <string>com.example.sage-test</string>
</dict>
</plist>
EOF
  cp "$work/program" "$contents/MacOS/Sage"
  cp "$work/program" "$contents/Resources/node/bin/node"
  cp "$work/program" "$contents/Resources/ollama/ollama"
  cp "$work/library.dylib" "$contents/Frameworks/libSageTest.dylib"
  printf 'not code\n' >"$contents/Resources/notes.txt"
}

# Run sign-app.sh with the stub, an empty log, and the identity in $1.
run() {
  : >"$log"
  PATH="$stubs:$PATH" STUB_CODESIGN_LOG="$log" SAGE_SIGN_IDENTITY="$1" \
    sh "$script" "$app" >"$work/out" 2>"$work/err"
}

# An ad hoc build with only known code signs the app once, as before.
make_app adhoc
run "" || fail "ad hoc: expected success, got: $(cat "$work/err")"
[ "$(cat "$log")" = "codesign --force --deep --sign - $app" ] ||
  fail "ad hoc: expected one ad hoc codesign of the app, got: $(cat "$log")"

# An ad hoc build with a program Sage does not know stops before it signs.
make_app adhoc-unknown
mkdir -p "$app/Contents/Resources/tools"
cp "$work/program" "$app/Contents/Resources/tools/extra"
if run ""; then
  fail "ad hoc: expected an unknown program to stop the script"
fi
grep -q "Contents/Resources/tools/extra is a program Sage does not know how to sign" "$work/err" ||
  fail "ad hoc: expected the unknown program to be named, got: $(cat "$work/err")"
[ ! -s "$log" ] || fail "ad hoc: expected no codesign call, got: $(cat "$log")"

# So does a program in a subfolder of Ollama's.
make_app adhoc-ollama-subfolder
mkdir -p "$app/Contents/Resources/ollama/mlx_metal_v3"
cp "$work/program" "$app/Contents/Resources/ollama/mlx_metal_v3/helper"
if run ""; then
  fail "ad hoc: expected a program in an Ollama subfolder to stop the script"
fi
grep -q "Contents/Resources/ollama/mlx_metal_v3/helper is a program Sage does not know how to sign" "$work/err" ||
  fail "ad hoc: expected the Ollama subfolder program to be named, got: $(cat "$work/err")"
[ ! -s "$log" ] || fail "ad hoc: expected no codesign call, got: $(cat "$log")"

# A Developer ID build signs each file the right way, then the app last.
make_app identity
run "Developer ID Application: Test (TEAMID)" || fail "identity: expected success, got: $(cat "$work/err")"
contents="$app/Contents"
id="Developer ID Application: Test (TEAMID)"
expected="$work/expected"
{
  echo "codesign --force --timestamp --sign $id $contents/Frameworks/libSageTest.dylib"
  echo "codesign --force --timestamp --options runtime --identifier com.example.sage-test.node --entitlements $root/scripts/entitlements/node.plist --sign $id $contents/Resources/node/bin/node"
  echo "codesign --force --timestamp --options runtime --identifier com.example.sage-test.ollama --sign $id $contents/Resources/ollama/ollama"
} | sort >"$expected"
lines=$(wc -l <"$log" | tr -d ' ')
[ "$lines" = 5 ] || fail "identity: expected 5 codesign calls, got: $(cat "$log")"
head -n 3 "$log" | sort | diff "$expected" - >/dev/null ||
  fail "identity: the nested files were signed with the wrong options: $(cat "$log")"
[ "$(sed -n 4p "$log")" = "codesign --force --timestamp --options runtime --entitlements $root/scripts/entitlements/sage.plist --sign $id $app" ] ||
  fail "identity: expected the app to be signed fourth, got: $(sed -n 4p "$log")"
[ "$(sed -n 5p "$log")" = "codesign --verify --deep --strict $app" ] ||
  fail "identity: expected a strict check last, got: $(sed -n 5p "$log")"

# A Developer ID build with an unknown program stops before it signs anything.
make_app identity-unknown
cp "$work/program" "$app/Contents/MacOS/extra"
if run "Developer ID Application: Test (TEAMID)"; then
  fail "identity: expected an unknown program to stop the script"
fi
grep -q "Contents/MacOS/extra is a program Sage does not know how to sign" "$work/err" ||
  fail "identity: expected the unknown program to be named, got: $(cat "$work/err")"
[ ! -s "$log" ] || fail "identity: expected no codesign call, got: $(cat "$log")"

echo "sign-app.test.sh: all cases passed"
