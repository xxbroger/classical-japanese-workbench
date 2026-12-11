#!/usr/bin/env bash
# =============================================================================
# Classical Japanese Workbench — shareable build (Apple Silicon Macs)
#
#   ./package.sh
#
# Produces, in ./dist/:
#   Classical Japanese Workbench.app            self-contained app
#   Classical-Japanese-Workbench-<version>.dmg  disk image to send to colleagues
#
# What goes inside the app (Contents/Resources/):
#   python/            a private, relocatable Python 3.11 (python-build-standalone)
#                      with the OCR packages installed (numpy, Pillow 11.3, onnxruntime,
#                      torch, transformers, …) — colleagues need nothing else installed
#   ndlkotenocr-lite/  NDL古典籍OCR-Lite (official models: RTMDet layout + PARSeq)
#   metom/             SakanaAI/Metom (official model) + the crop-OCR workers
#
# Left out on purpose:
#   - your fine-tuned "Custom v3" model (metom/models/) — the app hides that option
#   - dictionaries, your library, settings, API keys and training pairs: those live in
#     ~/Library/Application Support/ClassicalJapaneseWorkbench and the Keychain, never in the app
#
# Needs internet the first time (≈ 300 MB of downloads, cached in .package-cache/).
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

APP_NAME="Classical Japanese Workbench"
DIST_DIR="$SCRIPT_DIR/dist"
CACHE_DIR="$SCRIPT_DIR/.package-cache"
PY_MINOR="3.11"

step() { printf '\n==> %s\n' "$*"; }
die() { printf '\n!! %s\n' "$*" >&2; exit 1; }

[[ "$(uname -s)" == "Darwin" ]] || die "Run this on a Mac."
[[ "$(uname -m)" == "arm64" ]] || die "This packages an Apple Silicon (arm64) build; run it on an Apple Silicon Mac."
[[ -f "ndlkotenocr-lite/src/model/rtmdet-s-1280x1280.onnx" && -f "ndlkotenocr-lite/src/model/parseq-ndl-32x384-tiny-10.onnx" ]] \
  || die "ndlkotenocr-lite models not found in ./ndlkotenocr-lite/src/model"
[[ -f "metom/model_repo/model.safetensors" && -f "metom/model_repo/config.json" ]] \
  || die "Metom model not found in ./metom/model_repo (run metom/setup_metom.sh once)"

mkdir -p "$CACHE_DIR"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

# -----------------------------------------------------------------------------
step "[1/8] Building the app (./build.sh)"
./build.sh

STAGE_APP="$WORK_DIR/$APP_NAME.app"
ditto "$SCRIPT_DIR/$APP_NAME.app" "$STAGE_APP"
RES="$STAGE_APP/Contents/Resources"
VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$STAGE_APP/Contents/Info.plist" 2>/dev/null || echo 1.0.0)"

# -----------------------------------------------------------------------------
step "[2/8] Getting a relocatable Python $PY_MINOR (python-build-standalone)"
PY_TARBALL="$(ls "$CACHE_DIR"/cpython-${PY_MINOR}.*-aarch64-apple-darwin-install_only.tar.gz 2>/dev/null | tail -1 || true)"
if [[ -z "$PY_TARBALL" ]]; then
  PY_URL="${PBS_URL:-}"
  if [[ -z "$PY_URL" ]]; then
    PY_URL="$(curl -fsSL https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest \
      | /usr/bin/python3 -c '
import json, re, sys
rel = json.load(sys.stdin)
pat = re.compile(r"^cpython-3\.11\.\d+\+\d+-aarch64-apple-darwin-install_only\.tar\.gz$")
urls = [a["browser_download_url"] for a in rel.get("assets", []) if pat.match(a["name"])]
print(urls[0] if urls else "")
')"
  fi
  [[ -n "$PY_URL" ]] || die "Could not find a Python $PY_MINOR download. Set PBS_URL to a python-build-standalone aarch64-apple-darwin install_only .tar.gz URL and re-run."
  PY_TARBALL="$CACHE_DIR/$(basename "${PY_URL%%\?*}" | sed 's/%2B/+/g')"
  echo "    $PY_URL"
  curl -fL --progress-bar -o "$PY_TARBALL.part" "$PY_URL"
  mv "$PY_TARBALL.part" "$PY_TARBALL"
fi
tar -xzf "$PY_TARBALL" -C "$RES"          # -> $RES/python
PY="$RES/python/bin/python3"
[[ -x "$PY" ]] || die "Python did not unpack to $RES/python"
"$PY" --version

# -----------------------------------------------------------------------------
step "[3/8] Installing OCR packages into the app's Python"
# Same versions as the tested local setup (Pillow 11.3 matters: crop OCR resize is matched to it)
export PIP_DISABLE_PIP_VERSION_CHECK=1
"$PY" -m pip install --no-warn-script-location --cache-dir "$CACHE_DIR/pip" \
  "numpy==2.0.2" \
  "pillow==11.3.0" \
  "onnxruntime==1.19.2" \
  "pyyaml>=6.0" \
  "lxml>=5.0" \
  "networkx>=3.2" \
  "tqdm>=4.66" \
  "dill>=0.3.8" \
  "ordered-set>=4.1" \
  "protobuf>=4.25" \
  "pyparsing>=3.1" \
  "einops==0.8.2" \
  "safetensors==0.7.0" \
  "huggingface_hub==0.36.2" \
  "tokenizers==0.21.4" \
  "transformers==4.49.0" \
  "torch==2.8.0" \
  "torchvision==0.23.0"

step "[4/8] Trimming the Python install"
PYLIB="$RES/python/lib/python$PY_MINOR"
rm -rf "$PYLIB/test" "$PYLIB/idlelib" "$PYLIB/tkinter" "$PYLIB/turtledemo" "$PYLIB/ensurepip" \
       "$PYLIB/lib2to3/tests" "$RES/python/share" "$RES/python/include"
SP="$PYLIB/site-packages"
rm -rf "$SP/torch/include" "$SP/torch/share" "$SP/torch/test" "$SP/torch/testing/_internal/data" 2>/dev/null || true
find "$SP" -name "*.a" -delete 2>/dev/null || true
find "$RES/python" -name "__pycache__" -type d -prune -exec rm -rf {} + 2>/dev/null || true

# -----------------------------------------------------------------------------
step "[5/8] Adding the official OCR models"
# NDL古典籍OCR-Lite: code + official ONNX models + licences (no git history, GUI, training code or samples)
NDL_OUT="$RES/ndlkotenocr-lite"
mkdir -p "$NDL_OUT"
rsync -a --exclude "__pycache__" --exclude ".DS_Store" "ndlkotenocr-lite/src" "$NDL_OUT/"
cp "ndlkotenocr-lite/LICENCE" "ndlkotenocr-lite/LICENCE_DEPENDENCEIES" "ndlkotenocr-lite/README.md" "$NDL_OUT/"

# SakanaAI/Metom (Apache-2.0) + the workbench's crop workers; NOT the custom v3 model
MET_OUT="$RES/metom"
mkdir -p "$MET_OUT"
cp "metom/metom_worker.py" "metom/parseq_crop_worker.py" "$MET_OUT/"
rsync -a --exclude ".cache" --exclude "__pycache__" --exclude ".DS_Store" "metom/model_repo" "$MET_OUT/"
date -u +"%Y-%m-%dT%H:%M:%SZ" > "$MET_OUT/READY"

# The app looks for "<model folder>/.venv/bin/python": point both at the bundled Python
make_python_shim() {
  local dir="$1"
  mkdir -p "$dir/.venv/bin"
  cat > "$dir/.venv/bin/python" <<'SH'
#!/bin/sh
# Runs the Python bundled inside Classical Japanese Workbench.app
MODEL_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
RES_DIR="$(dirname "$MODEL_DIR")"
export PYTHONNOUSERSITE=1
export PYTHONDONTWRITEBYTECODE=1
unset PYTHONPATH PYTHONHOME
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
export HF_HUB_DISABLE_TELEMETRY=1
export HF_HOME="$HOME/Library/Caches/ClassicalJapaneseWorkbench/huggingface"
exec "$RES_DIR/python/bin/python3" "$@"
SH
  chmod 755 "$dir/.venv/bin/python"
  cp "$dir/.venv/bin/python" "$dir/.venv/bin/python3"
}
make_python_shim "$NDL_OUT"
make_python_shim "$MET_OUT"

# -----------------------------------------------------------------------------
step "[6/8] Checking that the bundled OCR runs offline"
"$MET_OUT/.venv/bin/python" -c "import numpy, PIL, onnxruntime, yaml, lxml, networkx, torch, transformers; print('    imports OK — numpy', numpy.__version__, '· Pillow', PIL.__version__, '· onnxruntime', onnxruntime.__version__, '· torch', torch.__version__)"
( cd "$MET_OUT" && "$MET_OUT/.venv/bin/python" metom_worker.py --verify-install | tail -1 )
( cd "$NDL_OUT/src" && "$NDL_OUT/.venv/bin/python" -c "import parseq, rtmdet; print('    ndlkotenocr-lite modules OK')" ) \
  || echo "    (warning: could not import the ndlkotenocr-lite modules — check the output above)"
rm -rf "$HOME/Library/Caches/ClassicalJapaneseWorkbench/huggingface/modules" 2>/dev/null || true

# Pre-compile so the read-only app never has to write .pyc files
"$PY" -m compileall -q -j 0 "$RES/python/lib" "$NDL_OUT/src" "$MET_OUT" >/dev/null 2>&1 || true

# -----------------------------------------------------------------------------
step "[7/8] Signing (ad-hoc)"
xattr -cr "$STAGE_APP" 2>/dev/null || true
# Every Mach-O inside Resources gets its own ad-hoc signature, then the app is sealed
find "$RES/python" -type f \( -name "*.so" -o -name "*.dylib" -o -perm -u+x \) -print0 \
  | while IFS= read -r -d '' f; do
      if file -b "$f" | grep -q "Mach-O"; then printf '%s\0' "$f"; fi
    done \
  | xargs -0 -n 50 -P 8 codesign --force --sign - --timestamp=none 2>/dev/null || true
codesign --force --sign - --timestamp=none "$STAGE_APP/Contents/MacOS/ClassicalJapaneseWorkbench"
codesign --force --sign - --timestamp=none "$STAGE_APP"
codesign --verify --strict "$STAGE_APP" && echo "    signature OK"

# -----------------------------------------------------------------------------
step "[8/8] Making the disk image"
# Eject an old copy of the disk image if it is still open, then replace the previous results
if [[ -d "/Volumes/$APP_NAME" ]]; then hdiutil detach "/Volumes/$APP_NAME" -quiet -force 2>/dev/null || true; fi
mkdir -p "$DIST_DIR"
for OLD in "$DIST_DIR/$APP_NAME.app" "$DIST_DIR"/Classical-Japanese-Workbench-*.dmg; do
  [[ -e "$OLD" ]] || continue
  for TRY in 1 2 3 4 5; do
    chmod -R u+w "$OLD" 2>/dev/null || true
    rm -rf "$OLD" 2>/dev/null && break
    sleep 1    # Finder may be writing .DS_Store files into a window showing dist/
  done
  [[ -e "$OLD" ]] && die "Could not remove the previous $(basename "$OLD"). Close any Finder window showing the dist folder, eject the old disk image, and run again."
done
ditto "$STAGE_APP" "$DIST_DIR/$APP_NAME.app"

DMG_SRC="$WORK_DIR/dmg"
mkdir -p "$DMG_SRC"
ditto "$STAGE_APP" "$DMG_SRC/$APP_NAME.app"
ln -s /Applications "$DMG_SRC/Applications"
cp "$SCRIPT_DIR/Resources/Package/READ ME FIRST.txt" "$DMG_SRC/READ ME FIRST.txt"
# Guides (Quick Start, Getting Started) go into the disk image next to the app
for GUIDE in "$SCRIPT_DIR"/Resources/Package/*.pdf; do
  [[ -f "$GUIDE" ]] && cp "$GUIDE" "$DMG_SRC/"
done
DMG="$DIST_DIR/Classical-Japanese-Workbench-$VERSION.dmg"
hdiutil create -quiet -volname "$APP_NAME" -srcfolder "$DMG_SRC" -fs HFS+ -format UDZO -imagekey zlib-level=9 -ov "$DMG"

APP_SIZE="$(du -sh "$DIST_DIR/$APP_NAME.app" | cut -f1)"
DMG_SIZE="$(du -sh "$DMG" | cut -f1)"
printf '\n==> Done.\n    App:  %s  (%s)\n    DMG:  %s  (%s)\n\n' "$DIST_DIR/$APP_NAME.app" "$APP_SIZE" "$DMG" "$DMG_SIZE"
echo "    Send the .dmg. Colleagues: open it, drag the app to Applications, then follow READ ME FIRST.txt."
