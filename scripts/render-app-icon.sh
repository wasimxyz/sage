#!/bin/sh
# Render Sage's app icon from scripts/app-icon.html with headless Chrome, then
# build the files the app ships:
#   assets/AppIcon.icns    the light icon at every size, for every macOS
#   assets/AppIcon.icon/   the Icon Composer source; this writes its two backgrounds
#   assets/Assets.car      AppIcon.icon compiled, with the dark icon, which
#                          macOS 26 and later use instead of AppIcon.icns
# The leaf layer, assets/AppIcon.icon/Assets/leaf.svg, is written by hand.
# Needs Google Chrome and Xcode 26 or later. Usage:
#   render-app-icon.sh
set -eu

root="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
page="$root/scripts/app-icon.html"
icon="$root/assets/AppIcon.icon"

if [ ! -x "$chrome" ]; then
  echo "render-app-icon: no Chrome at $chrome; set CHROME to its binary" >&2
  exit 1
fi
if ! xcrun --find actool >/dev/null 2>&1; then
  echo "render-app-icon: actool is missing; install Xcode 26 or later" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# shot <points> <scale> <out.png> <query>
shot() {
  rm -f "$3"
  "$chrome" --headless=new --disable-gpu --hide-scrollbars \
    --default-background-color=00000000 --force-device-scale-factor="$2" \
    --window-size="$1,$1" --screenshot="$3" "file://$page?p=$1&$4" >/dev/null 2>&1 || true
  want=$(($1 * $2))
  got="$(sips -g pixelWidth "$3" 2>/dev/null | awk '/pixelWidth/ { print $2 }')"
  if [ "$got" != "$want" ]; then
    echo "render-app-icon: $3 is ${got:-missing}, not ${want}px wide" >&2
    exit 1
  fi
}

mkdir "$work/AppIcon.iconset"
for size in 16 32 128 256 512; do
  shot "$size" 1 "$work/AppIcon.iconset/icon_${size}x${size}.png" "theme=day"
  shot "$size" 2 "$work/AppIcon.iconset/icon_${size}x${size}@2x.png" "theme=day"
done
iconutil -c icns "$work/AppIcon.iconset" -o "$root/assets/AppIcon.icns"

shot 1024 1 "$icon/Assets/sky-day.png" "theme=day&mode=full&parts=sky"
shot 1024 1 "$icon/Assets/sky-night.png" "theme=night&mode=full&parts=sky"

mkdir "$work/car"
xcrun actool "$icon" --compile "$work/car" --platform macosx \
  --minimum-deployment-target 11.0 --app-icon AppIcon --target-device mac \
  --output-partial-info-plist "$work/car/partial.plist" >/dev/null
cp "$work/car/Assets.car" "$root/assets/Assets.car"

echo "Wrote assets/AppIcon.icns, the backgrounds in assets/AppIcon.icon, and assets/Assets.car"
