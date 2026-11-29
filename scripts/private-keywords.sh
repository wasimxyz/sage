#!/bin/sh
# Fails when a keyword from .private-keywords shows up in what a push would
# send: the files on disk that git tracks or doesn't ignore, staged changes,
# their paths, and each commit on this branch that no remote has yet. For a
# commit, that means its message and the files it adds or changes.
#
# The file is gitignored and must be UTF-8. Each line is one keyword, matched
# as a whole word in any case, so a short name inside a longer word doesn't
# count. Blank lines and lines that start with # are skipped. A keyword can't hold \E, which git grep can't find. A worktree
# without its own copy uses the one in the main checkout. With no file, as in
# CI and a fresh clone, the check passes with a note.
#
# The report names only paths, line numbers, and commits, with each keyword in
# a path shown as ***. It never prints a matching line. If a keyword would
# still show, it prints only how many places matched. Git's own warnings, which
# can name a path, get the same mask.
set -eu

name=.private-keywords
if ! root=$(git rev-parse --show-toplevel 2>/dev/null); then
  echo "Not a git checkout, so the private keyword check is skipped."
  exit 0
fi
main=$(git -C "$root" worktree list --porcelain | sed -n '1s/^worktree //p')

file=""
for dir in "$root" "$main"; do
  if [ -n "$dir" ] && [ -f "$dir/$name" ]; then
    file="$dir/$name"
    break
  fi
done

if [ -z "$file" ]; then
  echo "No $name file, so the private keyword check is skipped."
  exit 0
fi

# A tracked or unignored keywords file would publish every keyword in it.
if ! git -C "$(dirname "$file")" check-ignore -q -- "$name"; then
  echo "$file isn't gitignored, so a commit could publish it. Keep $name in .gitignore, and untrack it with git rm --cached $name." >&2
  exit 1
fi

if ! iconv -f UTF-8 -t UTF-8 "$file" >/dev/null 2>&1; then
  echo "$file isn't UTF-8 text. Save it as UTF-8." >&2
  exit 1
fi

# Matching in any case beyond ASCII needs a UTF-8 locale, and an agent's shell
# often runs in C.
if [ "$(locale charmap 2>/dev/null)" != UTF-8 ]; then
  for candidate in C.UTF-8 en_US.UTF-8; do
    if [ "$(LC_ALL=$candidate locale charmap 2>/dev/null)" = UTF-8 ]; then
      LC_ALL=$candidate
      export LC_ALL
      break
    fi
  done
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/sage-private-keywords.XXXXXX")
capturing=false
cleanup() {
  if [ "$capturing" = true ]; then
    release_warnings
  fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

# Drop a byte order mark, trim each line, and drop blank lines and comments.
# An empty pattern would match every line.
patterns="$work/patterns"
bom=$(printf '\357\273\277')
sed -e "1s/^$bom//" -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' -e '/^#/d' "$file" >"$patterns"
if [ ! -s "$patterns" ]; then
  echo "$file has no keywords, so the private keyword check is skipped."
  exit 0
fi
count=$(grep -c '' "$patterns")

if [ "$(locale charmap 2>/dev/null)" != UTF-8 ] && LC_ALL=C grep -q "$(printf '[\200-\377]')" "$patterns"; then
  echo "A keyword in $file has a letter outside ASCII, which needs a UTF-8 locale, and none was found. Install C.UTF-8 or en_US.UTF-8." >&2
  exit 1
fi

# git grep never finds a fixed string that holds \E, so such a keyword would
# never match.
if grep -q -F '\E' "$patterns"; then
  echo "A keyword in $file holds \\E, which git grep can't find. Change that keyword." >&2
  exit 1
fi

found="$work/found"
: >"$found"

# grep and git grep exit 1 when nothing matches. Anything higher is an error.
matches() {
  "$@" || [ "$?" -eq 1 ]
}

# Prints each line it reads with every stretch of text that any keyword covers
# replaced by ***. Masking all keywords at once means a keyword inside another,
# such as a first name and a full name, can't leave part of the longer one. It
# and the last guards match inside longer words too, so they hide more than the
# search finds.
mask() {
  awk '
    NR == FNR { keywords[n++] = tolower($0); next }
    {
      lower = tolower($0)
      split("", covered)
      for (k = 0; k < n; k++) {
        size = length(keywords[k])
        from = 1
        while ((i = index(substr(lower, from), keywords[k])) > 0) {
          i += from - 1
          for (j = i; j < i + size; j++) covered[j] = 1
          from = i + 1
        }
      }
      out = ""
      run = 0
      for (j = 1; j <= length($0); j++) {
        if (j in covered) {
          if (!run) out = out "***"
          run = 1
        } else {
          out = out substr($0, j, 1)
          run = 0
        }
      }
      print out
    }' "$patterns" -
}

# Git's own warnings, such as one about a folder it can't open, can name a path
# with a keyword in it. While the search runs, they go to a file. This prints
# them with the same mask and last guard as the report.
warnings="$work/warnings"
release_warnings() {
  exec 2>&3 3>&-
  capturing=false
  if [ -s "$warnings" ]; then
    mask <"$warnings" >"$work/masked-warnings"
    if grep -a -q -i -F -f "$patterns" "$work/masked-warnings"; then
      echo "Git printed warnings that would show a keyword, so they're left out." >&2
    else
      cat "$work/masked-warnings" >&2
    fi
  fi
}

# Runs git grep over $1, which is --untracked, --cached, or a commit, and the
# paths after it. Prints each match as "path:line", or "path (binary)". The
# matching lines never leave this function.
locate() {
  where=$1
  shift
  matches git -C "$root" --literal-pathspecs grep -n -z -i -F -w --no-color -f "$patterns" "$where" -- "$@" >"$work/grep"
  LC_ALL=C tr '\0' '\034' <"$work/grep" | LC_ALL=C awk -v where="$where" '
    BEGIN { FS = "\034" }
    NF >= 3 { path = $1; at = ":" $2 }
    NF < 3 { path = $0; sub(/^Binary file /, "", path); sub(/ matches$/, "", path); at = " (binary)" }
    {
      if (where !~ /^--/ && index(path, where ":") == 1) path = substr(path, length(where) + 2)
      print path at
    }'
}

# Adds each path in the newline-separated list $1 that holds a keyword to the
# report, after $2.
search_paths() {
  matches grep -a -i -F -w -f "$patterns" "$1" >"$work/hits"
  mask <"$work/hits" | sed "s/^/$2/; s/\$/ (path)/" >>"$found"
}

exec 3>&2 2>"$warnings"
capturing=true

has_head=false
if git -C "$root" rev-parse -q --verify HEAD >/dev/null; then
  has_head=true
fi

# Files on disk, then staged changes that differ from them. A staged copy that
# matches HEAD is left to the commit search.
locate --untracked >"$work/disk"
mask <"$work/disk" >>"$found"
if [ "$has_head" = true ]; then
  git -C "$root" diff --cached --name-only -z --diff-filter=d HEAD >"$work/paths"
else
  git -C "$root" ls-files -z --cached >"$work/paths"
fi
LC_ALL=C tr '\0' '\n' <"$work/paths" >"$work/lines"
: >"$work/staged"
if [ -s "$work/lines" ]; then
  set --
  while IFS= read -r path; do
    set -- "$@" "$path"
  done <"$work/lines"
  locate --cached "$@" >"$work/staged"
fi
if [ -s "$work/disk" ]; then
  matches grep -a -F -x -v -f "$work/disk" "$work/staged" >"$work/staged-only"
else
  cp "$work/staged" "$work/staged-only"
fi
mask <"$work/staged-only" | sed 's/$/ (staged)/' >>"$found"

git -C "$root" ls-files -z --cached --others --exclude-standard >"$work/paths"
LC_ALL=C tr '\0' '\n' <"$work/paths" >"$work/lines"
search_paths "$work/lines" ""

# Commits on this branch that no remote has yet. Only the files a commit adds
# or changes count, so text a remote already has never fails the check.
revs=""
if [ "$has_head" = true ]; then
  revs=$(git -C "$root" rev-list HEAD --not --remotes)
fi
for rev in $revs; do
  short=$(git -C "$root" rev-parse --short "$rev")
  git -C "$root" log -1 --format=%B "$rev" >"$work/message"
  matches grep -a -i -F -w -f "$patterns" "$work/message" >"$work/hits"
  if [ -s "$work/hits" ]; then
    echo "commit $short message" >>"$found"
  fi

  git -C "$root" diff-tree -r -c --root --no-commit-id --name-only -z --diff-filter=d "$rev" >"$work/paths"
  LC_ALL=C tr '\0' '\n' <"$work/paths" >"$work/lines"
  [ -s "$work/lines" ] || continue
  set --
  while IFS= read -r path; do
    set -- "$@" "$path"
  done <"$work/lines"
  locate "$rev" "$@" >"$work/located"
  mask <"$work/located" | sed "s/^/commit $short /" >>"$found"
  search_paths "$work/lines" "commit $short "
done

release_warnings

if [ -s "$found" ]; then
  places=$(grep -c '' "$found")
  # The last guard: if masking missed a keyword, print only the count.
  if grep -a -q -i -F -f "$patterns" "$found"; then
    echo "Found private keywords, which a push would publish. The list would show a keyword, so it's left out. Count: $places." >&2
    exit 1
  fi
  echo "Found private keywords, which a push would publish. Each keyword in a path shows as ***." >&2
  sed 's/^/  /' "$found" >&2
  echo "Remove each one. For a commit, rewrite it before you push." >&2
  exit 1
fi

echo "No private keywords found ($count checked)."
