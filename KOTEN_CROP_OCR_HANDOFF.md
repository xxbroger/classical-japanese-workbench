# Standalone Classical Japanese Crop OCR — Project Handoff

**Created**: 2026-12-06  
**Target Platform**: macOS (Apple Silicon `arm64`, 100% offline inference)  
**Companion App**: `Classical Japanese Workbench.app` (`~/Classical Japanese Workbench Local/`)  
**Reference Prototype Branch**: `test/parseq-crop-inspector` (commit `c7c150c`)

---

## 1. Goal & Design Requirements

Spin out the drag-box character/strip recognition prototype from `Classical Japanese Workbench` into a **standalone, independently developed macOS app + shared OCR engine** so you can iterate on accuracy and fine-tune models without touching or rebuilding the main Workbench.

### Core Requirements
1. **System-wide macOS utility (works in any app)**:
   - Lives in the macOS menu bar with a global keyboard shortcut (e.g., `⌥⌘C` or `⇧⌥S`).
   - Lets you drag a selection box **anywhere on screen**—Safari/Chrome (NDL Digital Collections, IIIF viewers, Kokusho Database), Preview, PDF readers, Zotero, or Workbench.
   - Shows a lightweight floating HUD (`NSPanel`) with:
     - **NDL古典籍 PARSeq** reading (supports 1 character or a short 2–5 character vertical/horizontal strip across *kuzushiji*, *gyōsho*, and *kaisho*/Kanbun) + confidence + orientation toggle (`Auto` / `縦` / `横`) + single-char runner-up chips.
     - **SakanaAI/Metom** ranked *kuzushiji* Top-K candidates (optional side-by-side).
     - One-click **Copy** (plus optional auto-copy to clipboard).
     - **Save Pair** correction bar that appends `(crop.png, verified_text)` to a persistent training dataset (`training_corrections/`).
   - **Hot-swappable model checkpoints**: Switch between the base NDL ONNX model and any newly fine-tuned `.onnx` file in a `models/` folder from the menu bar—no app rebuild required.
2. **Effortless future integration back into `Classical Japanese Workbench`**:
   - Both the standalone app and Workbench share the same **engine contract** (a shared data directory such as `~/Library/Application Support/KotenCropOCR/` containing `models/active.onnx`, `config/NDLmoji.yaml`, `worker/parseq_crop_worker.py`, and `training_corrections/`).
   - When you fine-tune a better `.onnx` checkpoint and activate it in the standalone app, `Classical Japanese Workbench` automatically picks it up on next launch (or via a single path lookup in `ParseqCropService.swift`) with zero Workbench code changes.

---

## 2. Existing Working Assets on This Mac

All working prototype files live in `~/Classical Japanese Workbench Local/` on git branch `test/parseq-crop-inspector` (baseline `main` is untouched at `b84d3d1`):

| Component | Exact Local Path | Notes |
|---|---|---|
| **PARSeq ONNX Model** | `~/Classical Japanese Workbench Local/ndlkotenocr-lite/src/model/parseq-ndl-32x384-tiny-10.onnx` | 42.4 MB, CC BY 4.0, input `(1, 3, 32, 384)` |
| **PARSeq Charset** | `~/Classical Japanese Workbench Local/ndlkotenocr-lite/src/config/NDLmoji.yaml` | `model.charset_train`: 7,141 characters |
| **Python Runtime (ONNX)** | `~/Classical Japanese Workbench Local/ndlkotenocr-lite/.venv/bin/python` | Has `onnxruntime 1.19.2`, `Pillow`, `numpy`, `PyYAML` |
| **PARSeq Crop Worker** | `~/Classical Japanese Workbench Local/metom/parseq_crop_worker.py` | Persistent stdin/stdout JSON-lines worker; already smoke-tested (~94 ms/crop) |
| **Metom Worker & Model** | `~/Classical Japanese Workbench Local/metom/metom_worker.py`, `metom/model_repo/`, `metom/.venv/` | Optional single-char *kuzushiji* ViT classifier (`SakanaAI/Metom`, Apache 2.0) |
| **Swift Worker Reference** | `~/Classical Japanese Workbench Local/Sources/ClassicalJapaneseWorkbench/ParseqCropService.swift` | Reference Swift code for persistent `Process` management, `--protocol-test`, and `training_corrections/` JSONL writer |
| **Saved Training Pairs** | `~/Classical Japanese Workbench Local/training_corrections/` | Created on first `Save Pair`: `crops/crop_<ts>_<id>.png` + `labels.jsonl` |

---

## 3. Exact PARSeq Preprocessing & Worker Contract

Preserve these exact preprocessing details (matching `ndlkotenocr-lite/src/parseq.py`) in both local inference and Colab fine-tuning/evaluation:

- **Orientation**: Vertical strips (`height > width`) are rotated **90° counter-clockwise** (`PIL.Image.ROTATE_90`) before resizing. For roughly square single-character crops (`0.72 <= h/w <= 1.18`), `parseq_crop_worker.py` evaluates both vertical and horizontal orientations and prefers vertical unless horizontal beats it in confidence by `> 0.08`.
- **Resize**: `(width=384, height=32)` (`PIL.Image.resize((384, 32))`).
- **Color & Normalization**:
  - Convert RGB → **BGR**: `resized = resized[:, :, ::-1]`
  - Scale to `[-1, 1]`: `(resized / 255.0 - 0.5) * 2.0`
  - Transpose to NCHW float32: `(1, 3, 32, 384)`
- **Decoding**:
  - Output logits shape: `(1, seq_len, vocab_size)`
  - Token `0` = EOS (stop decoding)
  - Token `k >= 1` = `charlist[k - 1]` from `NDLmoji.yaml` (`model.charset_train`)

### Stdin/Stdout JSON-Lines Protocol (`parseq_crop_worker.py`)
- **Startup**: Worker prints one ready line to stdout:
  ```json
  {"status": "ready", "engine": "parseq-ndl-koten", "vocabSize": 7141}
  ```
- **Request** (one JSON line to stdin):
  ```json
  {"imagePath": "/tmp/crop.png", "topK": 6, "orientation": "auto"}
  ```
  (`orientation`: `"auto"` | `"vertical"` | `"horizontal"`; shutdown via `{"cmd": "quit"}`)
- **Response** (one JSON line to stdout):
  ```json
  {
    "ok": true,
    "engine": "parseq-ndl-koten",
    "elapsedMs": 94,
    "text": "即心念仏",
    "confidence": 0.9621,
    "charCount": 4,
    "orientation": "vertical",
    "cropSize": {"w": 48, "h": 180},
    "candidates": []
  }
  ```
  (`candidates` contains position-0 top-K `{char, prob, codepoint}` when `charCount <= 1`.)

### Training Pair Format (`training_corrections/labels.jsonl`)
Each `Save Pair` appends one JSON object per line alongside `crops/crop_YYYYMMDD_HHMMSS_<id>.png`:
```json
{
  "doc_title": "即心念仏聞書",
  "image": "crops/crop_20261206_143012_a1b2c3.png",
  "metom_top": "心",
  "orientation": "vertical",
  "page": 3,
  "parseq_pred": "必",
  "saved_at": "2026-12-06T22:30:12Z",
  "text": "心",
  "witness_title": "Edition PDF"
}
```
*(In the standalone app, `doc_title` / `witness_title` can optionally store the frontmost macOS app name or browser tab title for provenance.)*

---

## 4. Recommended Standalone Architecture

Create a new, separate repo/folder (e.g., `~/KotenCropOCR/`):

```text
~/KotenCropOCR/
├── App/                         # Native Swift macOS Menu-Bar App (arm64, no Xcode required)
│   ├── main.swift               # NSApplication (.accessory menu-bar agent)
│   ├── StatusBarController.swift # Menu bar icon, model switcher, hotkey trigger, preferences
│   ├── ScreenSnipCapture.swift  # Interactive drag-box screen capture (screencapture -i -r or ScreenCaptureKit)
│   ├── FloatingResultHUD.swift  # Non-activating floating NSPanel: PARSeq + Metom + Save Pair + Copy
│   ├── EngineManager.swift      # Persistent PARSeq & Metom worker manager (reads active model)
│   └── build.sh                 # Builds KotenCropOCR.app
├── engine/
│   ├── parseq_crop_worker.py    # Extended with --model <path.onnx> --charset <path.yaml>
│   └── metom_worker.py          # Optional Kuzushiji secondary engine
├── training/
│   ├── prepare_dataset.py       # Converts training_corrections/labels.jsonl -> PARSeq/LMDB train & val splits
│   ├── eval_benchmark.py        # Benchmarks base vs. fine-tuned .onnx on held-out crops (CER / exact match)
│   └── colab_finetune_parseq.ipynb  # Google Colab (A100/L4) fine-tuning + ONNX export notebook
└── README.md
```

### Shared Runtime Directory (Workbench Integration Contract)
Store mutable models and collected pairs in a standard user folder:
`~/Library/Application Support/KotenCropOCR/`
- `models/` — `base-ndl-parseq.onnx` plus any fine-tuned `custom-v1.onnx`, `custom-v2.onnx`, etc.
- `active_model.json` — `{"modelPath": "...", "charsetPath": "..."}`
- `training_corrections/` — unified `crops/` + `labels.jsonl` collected from **both** the standalone app and Workbench.

**How `Classical Japanese Workbench` integrates later**:
Update `ParseqCropService.swift` (just ~15 lines) to check `~/Library/Application Support/KotenCropOCR/active_model.json` first and fall back to the bundled `ndlkotenocr-lite` model. No UI or build coupling required.

---

## 5. Model Accuracy & Colab Fine-Tuning Strategy

You have Google Colab GPU quotas (Google AI Ultra), which are ideal for iterating on PARSeq accuracy:

1. **Collect real domain pairs passively** via `Save Pair` while reading manuscripts in your browser or Workbench:
   - **~150–300 pairs**: Enough for a solid held-out benchmark (`eval_benchmark.py`) and a first LoRA / light fine-tune test.
   - **~500–1,500 pairs** (mixing single characters and 2–5 character strips from your specific texts/scripts—e.g. Tendai/Jōdo *kanbun* woodblocks, *setsuwa* manuscripts, *kuzushiji*): Strong, noticeable accuracy gains.
2. **Prevent catastrophic forgetting**: Mix your collected pairs with a small replay subset (~20–30%) of general NDL / Kuzushiji crops during fine-tuning, and train with a low learning rate (`1e-4` to `3e-4`) starting from NDL's pretrained PARSeq checkpoint.
3. **Training & ONNX export references**:
   - NDL Lab training & ONNX conversion guide: `https://github.com/ndl-lab/ndlocr-lite/blob/master/train/README.md`
   - NDL古典籍OCR-Lite repo: `https://github.com/ndl-lab/ndlkotenocr-lite`
   - Upstream PARSeq repo: `https://github.com/baudm/parseq`
   - SakanaAI/Metom repo: `https://huggingface.co/SakanaAI/Metom`
4. **Drop-in evaluation loop**:
   - Export fine-tuned PyTorch `.ckpt` → `.onnx` in Colab (`convert2onnx.py`).
   - Download `.onnx` into `~/Library/Application Support/KotenCropOCR/models/`.
   - Run `eval_benchmark.py` locally to compare CER / accuracy against `base-ndl-parseq.onnx`.
   - Select the new model in the menu bar and test immediately across Safari, Preview, and Workbench.

---

## 6. Suggested Milestones for the New Chat

1. **Milestone 1 — Standalone Menu-Bar App (`KotenCropOCR.app`)**:
   - Add `--model` and `--charset` CLI flags to `parseq_crop_worker.py`.
   - Build native Swift menu-bar app with global hotkey, interactive screen-region snip (`screencapture -i -r` to temp PNG), floating HUD (`NSPanel`), Copy, `Save Pair`, and `models/` switcher.
   - Note: Grant macOS **Screen Recording** permission once in *System Settings → Privacy & Security → Screen & System Audio Recording* so screen capture works over browsers and PDFs.
2. **Milestone 2 — Local Benchmark & Colab Fine-Tuning Pipeline**:
   - Build `eval_benchmark.py` + `prepare_dataset.py` + `colab_finetune_parseq.ipynb` that reads `training_corrections/` directly, fine-tunes PARSeq on Colab GPU, and exports a drop-in `.onnx`.
3. **Milestone 3 — Workbench Integration**:
   - Point `ParseqCropService.swift` in `Classical Japanese Workbench` at `~/Library/Application Support/KotenCropOCR/active_model.json` and the shared `training_corrections/` folder, then merge `test/parseq-crop-inspector` into `main`.
