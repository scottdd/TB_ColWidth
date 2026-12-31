#!/usr/bin/env bash
# Build the TB_ColWidth Thunderbird/Betterbird .xpi package from src/ into dist/.
# Run as needed from the repository root or any working directory.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist"
VERSION="$(python3 -c 'import json; print(json.load(open("'"$ROOT_DIR/src/manifest.json"'"))["version"])')"
OUT_XPI="$DIST_DIR/tb_colwidth-${VERSION}-tb.xpi"

mkdir -p "$DIST_DIR"
rm -f "$OUT_XPI"

cd "$ROOT_DIR/src"
python3 - "$OUT_XPI" << 'PY'
import os
import sys
import zipfile

out_xpi = sys.argv[1]
with zipfile.ZipFile(out_xpi, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk("."):
        dirs.sort()
        for f in sorted(files):
            full_path = os.path.join(root, f)
            arcname = os.path.relpath(full_path, ".").replace(os.sep, "/")
            zf.write(full_path, arcname)

print(f"Built {out_xpi} ({os.path.getsize(out_xpi)} bytes)")
PY
