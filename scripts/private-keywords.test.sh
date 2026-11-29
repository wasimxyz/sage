#!/bin/sh
# private-keywords.sh must find a keyword wherever a push would publish it, and
# must never print one. A miss could put a word from your journal on GitHub. A
# printed keyword would reach the cloud model behind any agent that runs the
# check. The keywords here are made up.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
script="$root/scripts/private-keywords.sh"

fail() {
  echo "$1" >&2
  exit 1
}

[ -f "$script" ] || fail "missing scripts/private-keywords.sh"

# `git rebase -x` and `git bisect run` set GIT_DIR and friends, which would
# point every git command here at the real repo.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)

work=$(mktemp -d "${TMPDIR:-/tmp}/sage-private-keywords-test.XXXXXX")
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT

# Keep your own git config out of the test repos, and stop git from finding a
# repo above the work folder.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CEILING_DIRECTORIES="$work"
export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.com

repo="$work/repo"
mkdir -p "$repo" "$work/tmp"
git -C "$repo" init -q -b main
printf '.private-keywords\nignored/\n' >"$repo/.gitignore"
printf 'abc\n' >"$repo/readme.md"
git -C "$repo" add .
git -C "$repo" commit -q -m "Start"
pushed() {
  git -C "$repo" update-ref refs/remotes/origin/main HEAD
}
pushed

# Runs the check in $1, or the repo, and sets status and out. The rest of the
# arguments go in front of the command, such as LC_ALL=C.
run() {
  dir=${1:-$repo}
  if [ "$#" -gt 0 ]; then
    shift
  fi
  status=0
  out=$(cd "$dir" && env TMPDIR="$work/tmp" "$@" sh "$script" 2>&1) || status=$?
}

passes() {
  [ "$status" -eq 0 ] || fail "$1: the check exited $status, not 0. Output: $out"
}

# The check failed, said $2, and printed no part of a keyword.
finds() {
  [ "$status" -eq 1 ] || fail "$1: the check exited $status, not 1. Output: $out"
  printf '%s\n' "$out" | grep -Fq -- "$2" || fail "$1: the report lacks \"$2\". Output: $out"
  if printf '%s\n' "$out" | grep -iq -e juniper -e vale -e milie; then
    fail "$1: the report printed a keyword. Output: $out"
  fi
}

# Outside a git checkout, the check passes with a note.
mkdir "$work/plain"
run "$work/plain"
passes "Outside a git checkout"
printf '%s\n' "$out" | grep -Fq 'Not a git checkout' || fail "Outside a git checkout, the check doesn't say so. Output: $out"

# No keywords file passes with a note.
run
passes "No keywords file"
printf '%s\n' "$out" | grep -Fq 'skipped' || fail "With no keywords file, the check doesn't say it skipped. Output: $out"

# Only comments and blank lines pass with a note.
printf '# A comment\n\n   \n' >"$repo/.private-keywords"
run
passes "A keywords file with no keywords"
printf '%s\n' "$out" | grep -Fq 'has no keywords' || fail "With no keywords, the check doesn't say so. Output: $out"

# A keywords file that isn't UTF-8 is refused.
printf 'caf\351\n' >"$repo/.private-keywords"
run
finds "A Latin-1 keywords file" "isn't UTF-8"

# git grep can't find a keyword that holds \E, so it's refused.
printf 'Juniper\\Evale\n' >"$repo/.private-keywords"
run
finds "A keyword with \\E" 'holds \E'

# The first line starts with a byte order mark. Keywords are trimmed, CRLF
# included. "Vale" sits inside "Juniper Vale". "a.c" is plain text, so "abc" in
# readme.md doesn't match. Ignored files, the keywords file among them, aren't
# searched.
printf '\357\273\277Vale\n# People\n  Juniper Vale  \r\na.c\nÉmilie\n' >"$repo/.private-keywords"
mkdir "$repo/ignored"
printf 'Juniper Vale\n' >"$repo/ignored/notes.md"
run
passes "A clean repo"
printf '%s\n' "$out" | grep -Fq '(4 checked)' || fail "The check didn't count 4 keywords. Output: $out"

# The first keyword still works after the byte order mark.
printf 'Over the vale.\n' >"$repo/notes.md"
run
finds "A keyword after a byte order mark" "notes.md:1"

# A letter outside ASCII in another case, from a shell in the C locale.
printf 'Met émilie today.\n' >"$repo/notes.md"
run "" LC_ALL=C
finds "An accented keyword in the C locale" "notes.md:1"

# Keywords match whole words only. One inside a longer word doesn't count, in a
# file, a path, or a commit and its message.
printf 'A prevalent view.\nsha512-x9VALEq2 Émilies\n' >"$repo/notes.md"
mkdir "$repo/people"
printf 'Nothing here.\n' >"$repo/people/Valentine.md"
git -C "$repo" add notes.md people
git -C "$repo" commit -q -m "Add prevalent notes"
run
passes "A keyword inside a longer word"
git -C "$repo" rm -q -r notes.md people
git -C "$repo" commit -q -m "Remove the notes"
pushed

# An apostrophe or a dash ends a word, so a keyword next to one counts.
printf "Vale's notes.\n" >"$repo/notes.md"
printf 'Nothing here.\n' >"$repo/vale-notes.md"
run
finds "A keyword before an apostrophe" "notes.md:1"
finds "A keyword before a dash, in a path" "***-notes.md (path)"
rm "$repo/notes.md" "$repo/vale-notes.md"

# A staged file, in any case, listed once.
printf 'line one\nMet JUNIPER VALE today.\n' >"$repo/notes.md"
git -C "$repo" add notes.md
run
finds "A staged file" "notes.md:2"
if printf '%s\n' "$out" | grep -Fq '(staged)'; then
  fail "A staged copy that matches the disk was listed twice. Output: $out"
fi

# A staged copy that the disk no longer has.
printf 'line one\nline two\n' >"$repo/notes.md"
run
finds "A staged copy" "notes.md:2 (staged)"

# An untracked file that git doesn't ignore.
printf 'line one\nMet Juniper Vale today.\n' >"$repo/notes.md"
git -C "$repo" rm -q -f --cached notes.md
run
finds "An untracked file" "notes.md:2"
rm "$repo/notes.md"

# A path, masked whole even though "Vale" is inside "Juniper Vale".
mkdir "$repo/people"
printf 'Nothing here.\n' >"$repo/people/Juniper Vale.md"
run
finds "A path" "people/***.md (path)"
rm -r "$repo/people"

# A binary file.
printf 'x\000Juniper Vale\000' >"$repo/data.bin"
run
finds "A binary file" "data.bin (binary)"
rm "$repo/data.bin"

# Git warns about a folder it can't open, and the warning names the folder. Git
# can't commit that folder either, so the check passes. Root can still open it,
# so this case runs only when the folder is shut.
mkdir "$repo/Juniper Vale"
printf 'x\n' >"$repo/Juniper Vale/notes.md"
chmod 000 "$repo/Juniper Vale"
if [ ! -r "$repo/Juniper Vale" ]; then
  run
  chmod 755 "$repo/Juniper Vale"
  passes "A folder git can't open"
  if printf '%s\n' "$out" | grep -iq -e juniper -e vale; then
    fail "A folder git can't open: git's warning printed a keyword. Output: $out"
  fi
fi
chmod 755 "$repo/Juniper Vale"
rm -r "$repo/Juniper Vale"

# A git error that quotes a keyword is masked too, and the check still fails. A
# stand-in git fails each search this way.
mkdir "$work/bin"
real_git=$(command -v git)
cat >"$work/bin/git" <<EOF
#!/bin/sh
for arg; do
  if [ "\$arg" = grep ]; then
    echo "fatal: can't search for 'Juniper Vale'" >&2
    exit 128
  fi
done
exec "$real_git" "\$@"
EOF
chmod +x "$work/bin/git"
run "" PATH="$work/bin:$PATH"
finds "A git error" "can't search for '***'"

# A commit no remote has, even after a later commit removes the file.
printf 'line one\nMet Juniper Vale today.\n' >"$repo/notes.md"
git -C "$repo" add notes.md
git -C "$repo" commit -q -m "Add notes"
added=$(git -C "$repo" rev-parse --short HEAD)
git -C "$repo" rm -q notes.md
git -C "$repo" commit -q -m "Remove notes"
run
finds "An unpushed commit" "commit $added notes.md:2"
pushed
run
passes "A pushed commit"

# Text a remote already has doesn't fail later commits that leave it alone, so
# removing it clears the check.
printf 'Juniper Vale\n' >"$repo/old.md"
git -C "$repo" add old.md
git -C "$repo" commit -q -m "Add old notes"
pushed
printf 'Other.\n' >"$repo/other.md"
git -C "$repo" add other.md
git -C "$repo" commit -q -m "Add other notes"
git -C "$repo" rm -q old.md
git -C "$repo" commit -q -m "Remove old notes"
run
passes "Pushed text, removed in an unpushed commit"
pushed

# An unpushed commit message.
git -C "$repo" commit -q --allow-empty -m "Talk with juniper vale"
message=$(git -C "$repo" rev-parse --short HEAD)
run
finds "An unpushed commit message" "commit $message message"
pushed
run
passes "A pushed commit message"

# A worktree with no keywords file uses the main checkout's.
git -C "$repo" worktree add -q -b side "$work/tree"
printf 'Juniper Vale\n' >"$work/tree/notes.md"
run "$work/tree"
finds "A worktree" "notes.md:1"

# A worktree's own keywords file comes first.
printf 'other word\n' >"$work/tree/.private-keywords"
run "$work/tree"
passes "A worktree with its own keywords file"

# If the list itself would show a keyword, only the count prints. A keyword
# that matches the word "message" shows this.
printf 'message\n' >"$work/tree/.private-keywords"
git -C "$work/tree" commit -q --allow-empty -m "A message"
run "$work/tree"
[ "$status" -eq 1 ] || fail "A keyword the list would show: the check exited $status, not 1. Output: $out"
printf '%s\n' "$out" | grep -Fq "it's left out. Count: 1." || fail "A keyword the list would show: the check didn't print only the count. Output: $out"
if printf '%s\n' "$out" | grep -iq 'message'; then
  fail "A keyword the list would show: the report printed it. Output: $out"
fi

# A keywords file that git doesn't ignore is refused.
bare="$work/unignored"
mkdir "$bare"
git -C "$bare" init -q -b main
printf 'Juniper Vale\n' >"$bare/.private-keywords"
run "$bare"
finds "An unignored keywords file" "isn't gitignored"

# A keywords file that git tracks is refused too.
printf '.private-keywords\n' >"$bare/.gitignore"
git -C "$bare" add -f .gitignore .private-keywords
run "$bare"
finds "A tracked keywords file" "isn't gitignored"

[ -z "$(ls -A "$work/tmp")" ] || fail "private-keywords.sh left temporary files behind."

echo "private keywords tests passed"
