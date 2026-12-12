#!/bin/bash
# Rebuilds the screenshots and the PDF of the Getting Started Guide.
# Serve Resources/ first:  cd Resources && python3 -m http.server 8791 --bind 127.0.0.1
set -e
cd "$(dirname "$0")"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
BASE="http://127.0.0.1:${PORT:-8791}/Package/Getting%20Started%20source"
PROFILE="$(mktemp -d)"
shot() { # name scene [crop x,y,w,h]
  local size="1440,900" q="s=$2"
  if [ -n "$3" ]; then IFS=, read -r x y w h <<<"$3"; size="$w,$h"; q="$q&crop=$3"; fi
  "$CHROME" --headless=new --user-data-dir="$PROFILE" --hide-scrollbars --force-device-scale-factor=2 \
    --window-size="$size" --virtual-time-budget=9000 --screenshot="shots/$1.png" "$BASE/shot.html?$q" 2>/dev/null
}
if [ "$1" != "pdf" ]; then
  if [ -n "$1" ]; then grep -E "^shot $1 " shots.txt | while read -r _ n s c; do shot "$n" "$s" "$c"; done; rm -rf "$PROFILE"; exit 0
  else while read -r _ n s c; do [ -n "$n" ] && shot "$n" "$s" "$c"; done < shots.txt; fi
fi
"$CHROME" --headless=new --user-data-dir="$PROFILE" --no-pdf-header-footer --virtual-time-budget=5000 \
  --print-to-pdf="../Getting Started Guide.pdf" "$BASE/guide.html" 2>/dev/null
rm -rf "$PROFILE"
echo "Done: Resources/Package/Getting Started Guide.pdf"
