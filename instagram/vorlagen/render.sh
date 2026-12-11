#!/bin/zsh
# Rendert eine Vorlage als PNG.
# Aufruf: ./render.sh <vorlage.html> "<url-parameter>" <ziel.png> <breite> <hoehe>
set -e
cd "${0:A:h}"
vorlage="$1"; params="$2"; ziel="$3"; w="${4:-1080}"; h="${5:-1350}"
url="file://${PWD}/${vorlage}"
[[ -n "$params" ]] && url="${url}?$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe="=&"))' "$params")"
mkdir -p "${ziel:h}"
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars \
  --allow-file-access-from-files --force-device-scale-factor=1 --virtual-time-budget=3000 \
  --window-size="${w},${h}" --screenshot="${ziel:A}" "$url" 2>/dev/null
echo "gespeichert: ${ziel:A}"
