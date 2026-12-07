#!/bin/bash
# Packs the סת"ם library's program (not its books – the installer downloads those from Sefaria on each PC)
# into app/install/stam-library.tar.gz, for the one-button installer.   Run:  bash pc/pack-stam-library.sh [library folder]
set -e
SRC="${1:-$HOME/sofer-library}"
OUT="$(cd "$(dirname "$0")/.." && pwd)/app/install/stam-library.tar.gz"
cd "$SRC"
FILES="app/server.py app/library.py app/letters.py app/hebrew.py app/sources.py app/web/index.html start.sh README.md"
for f in $FILES; do [ -f "$f" ] || { echo "missing $SRC/$f"; exit 1; }; done
tar --owner=0 --group=0 --mtime='2026-01-01' -czf "$OUT" $FILES
echo "packed $(grep -m1 '^VERSION' app/server.py) -> $OUT ($(du -h "$OUT" | cut -f1))"
