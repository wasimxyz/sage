#!/bin/sh
# Unpack the app that release.yml's build job packed, for its sign job. The
# build job ran npm code, so the tar is not trusted. This takes only Sage.app,
# and stops if a link in it points outside the app or to nothing, because
# codesign writes through links while the signing key is loaded.
#
# Usage: sh scripts/unpack-app.sh <tar> <folder>
set -eu

if [ "$#" -ne 2 ]; then
  echo "usage: sh scripts/unpack-app.sh <tar> <folder>" >&2
  exit 1
fi
archive="$1"
dest="$2"

if tar -tf "$archive" | grep -Evq '^Sage\.app(/|$)'; then
  echo "unpack-app: the archive holds files outside Sage.app" >&2
  exit 1
fi

# tar refuses `..` and writing through a link, but it keeps a link that points
# anywhere.
mkdir -p "$dest"
tar -xf "$archive" -C "$dest"

if [ -L "$dest/Sage.app" ] || [ ! -d "$dest/Sage.app" ]; then
  echo "unpack-app: Sage.app in the archive is not a folder" >&2
  exit 1
fi
app=$(CDPATH='' cd -P -- "$dest/Sage.app" && pwd -P)

# realpath follows a link to its end, so links that each look local but chain
# out of the app are caught too. It fails on a link to nothing.
find "$app" -type l -exec sh -c '
  app="$1"
  shift
  for link do
    target=$(realpath "$link" 2>/dev/null) || target=""
    case "$target" in
      "$app" | "$app"/*) ;;
      *)
        echo "unpack-app: Sage.app/${link#"$app"/} links outside Sage.app or to nothing" >&2
        exit 1
        ;;
    esac
  done
' sh "$app" {} +
