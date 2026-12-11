#!/usr/bin/env bash
# Rendert eine Vorlage als PNG (macOS und Linux).
# Aufruf: ./render.sh <vorlage.html> "<url-parameter>" <ziel.png> <breite> <hoehe>
# Chrome/Chromium wird automatisch gesucht; sonst Pfad per CHROME=/pfad/zu/chrome setzen.
set -e
cd "$(dirname "$0")"
vorlage="$1"; params="$2"; ziel="$3"; w="${4:-1080}"; h="${5:-1350}"

chrome="${CHROME:-}"
if [[ -z "$chrome" ]]; then
  for kandidat in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" google-chrome google-chrome-stable chromium chromium-browser; do
    if [[ -x "$kandidat" ]] || command -v "$kandidat" >/dev/null 2>&1; then chrome="$kandidat"; break; fi
  done
fi
if [[ -z "$chrome" ]]; then
  echo "Kein Chrome/Chromium gefunden. Installieren (z. B. npx -y playwright install chromium) oder CHROME=... setzen." >&2
  exit 1
fi

url="file://${PWD}/${vorlage}"
if [[ -n "$params" ]]; then
  url="${url}?$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe="=&"))' "$params")"
fi
mkdir -p "$(dirname "$ziel")"
ziel_abs="$(cd "$(dirname "$ziel")" && pwd)/$(basename "$ziel")"
"$chrome" --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
  --allow-file-access-from-files --force-device-scale-factor=1 --virtual-time-budget=3000 \
  --window-size="${w},${h}" --screenshot="$ziel_abs" "$url" 2>/dev/null
echo "gespeichert: $ziel_abs"
