#!/bin/sh
# Builds src/app/fonts/BricolageCount.woff2: Bricolage Grotesque SemiBold, width 75, optical size 24, digits only, tnum kept. OFL 1.1.
# Usage: sh scripts/make-count-font.sh [output path]   (default src/app/fonts/BricolageCount.woff2)
set -eu
OUT=${1:-src/app/fonts/BricolageCount.woff2}
URL='https://raw.githubusercontent.com/google/fonts/b9f6c712059d72742282ebdf06eadfc264c827f3/ofl/bricolagegrotesque/BricolageGrotesque%5Bopsz,wdth,wght%5D.ttf'
SRC_SHA=413e7357809ddd12fd80a96a8a396de0e401638d4acd3cb3e37532f0472ac682   # Version 1.001, google/fonts commit b9f6c71 (2023-07-19)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
curl -fsSL -o "$T/src.ttf" "$URL"
echo "$SRC_SHA  $T/src.ttf" | shasum -a 256 -c -
python3 -m venv "$T/v" && "$T/v/bin/pip" -q install fonttools==4.69.1 brotli==1.2.1
"$T/v/bin/fonttools" varLib.instancer "$T/src.ttf" wght=600 wdth=75 opsz=24 --no-recalc-timestamp -q -o "$T/inst.ttf"
# Name it SemiBold and clear the Regular bit, so no engine treats it as weight 400 and synthesizes bold.
"$T/v/bin/python" -I - "$T/inst.ttf" "$T/named.ttf" <<'PY'
import sys
from fontTools.ttLib import TTFont
f = TTFont(sys.argv[1], recalcTimestamp=False)
n = f['name']
for nid in (16, 17, 21, 22, 25):
    n.removeNames(nameID=nid)
for nid, v in {1: 'Bricolage Grotesque Count', 2: 'SemiBold', 4: 'Bricolage Grotesque Count SemiBold', 6: 'BricolageGrotesqueCount-SemiBold'}.items():
    n.setName(v, nid, 3, 1, 0x409)
    if n.getName(nid, 1, 0, 0) is not None:
        n.setName(v, nid, 1, 0, 0)
os2 = f['OS/2']
os2.usWeightClass = 600
os2.fsSelection &= ~(1 << 6)   # REGULAR off; keeps USE_TYPO_METRICS
os2.fsSelection &= ~((1 << 0) | (1 << 5))   # not italic, not bold
f['head'].macStyle &= ~0b11
f.save(sys.argv[2])
PY
"$T/v/bin/pyftsubset" "$T/named.ttf" --unicodes=U+0030-0039 --layout-features=tnum --name-IDs='*' --flavor=woff2 --output-file="$OUT"
wc -c < "$OUT" | tr -d ' '; shasum -a 256 "$OUT"