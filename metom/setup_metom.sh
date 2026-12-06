#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

VENV_DIR="$SCRIPT_DIR/.venv"
MODEL_DIR="$SCRIPT_DIR/model_repo"
READY_FLAG="$SCRIPT_DIR/READY"

echo "==> [1/4] Creating isolated Python virtual environment in $VENV_DIR ..."
/usr/bin/python3 -m venv "$VENV_DIR"

echo "==> [2/4] Installing PyTorch (Apple Silicon), Transformers v4, and Einops ..."
"$VENV_DIR/bin/pip" install --upgrade pip wheel setuptools
"$VENV_DIR/bin/pip" install \
  "numpy>=1.26,<2.1" \
  "pillow>=10.0" \
  "einops>=0.7" \
  "safetensors>=0.4" \
  "huggingface_hub>=0.23,<1.0" \
  "torch>=2.4,<2.9" \
  "torchvision>=0.19,<0.24" \
  "transformers>=4.41,<4.50"

echo "==> [3/4] Downloading SakanaAI/Metom (Apache-2.0, 5.64M params) for 100% offline use ..."
"$VENV_DIR/bin/python" - <<'PY'
import os
from huggingface_hub import snapshot_download

script_dir = os.getcwd()
model_dir = os.path.join(script_dir, "model_repo")
os.makedirs(model_dir, exist_ok=True)

# Try transformers-v4 revision first (compatible with Python 3.9 + transformers 4.x), fallback to main
try:
    snapshot_download(
        repo_id="SakanaAI/Metom",
        revision="transformers-v4",
        local_dir=model_dir,
    )
    print("Downloaded SakanaAI/Metom (revision: transformers-v4).")
except Exception as e:
    print(f"transformers-v4 branch note ({e}); downloading main ...")
    snapshot_download(
        repo_id="SakanaAI/Metom",
        local_dir=model_dir,
    )
    print("Downloaded SakanaAI/Metom (revision: main).")
PY

echo "==> [4/4] Verifying offline Metom inference on synthetic glyph crop ..."
"$VENV_DIR/bin/python" "$SCRIPT_DIR/metom_worker.py" --verify-install

date -u +"%Y-%m-%dT%H:%M:%SZ" > "$READY_FLAG"
echo "==> SakanaAI/Metom is installed and ready for offline use!"
