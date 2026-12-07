# Classical Japanese Workbench (Local macOS App) — Handoff Document

**Last Updated:** 2026-12-06  
**Project Root:** `~/Classical Japanese Workbench Local/`  
**Active Git Branch:** `test/parseq-crop-inspector` (commit `0e65377`; branched off `main` baseline `b84d3d1`)  
**Target Platform:** macOS (Apple Silicon `arm64`, native Swift 5 + `WKWebView`, 100% offline-first)  
**App Bundle:** `~/Classical Japanese Workbench Local/Classical Japanese Workbench.app`  
**Companion Standalone OCR App:** `~/Koten Crop OCR/build/KotenCropOCR.app`

---

## 1. Current Status

The standalone macOS app is built, ad-hoc signed, and passing its built-in verification suite (`--self-test`: `SELF_TEST_OK`) as well as live ONNX inference checks on both `24×384` (`koten-parseq-custom-v3.onnx`) and `32×384` (`parseq-ndl-32x384-tiny-10.onnx`) models.

All recent updates are integrated and live in the current build:
- **3-Model Drag-Box Crop Inspector (`🔍 Inspect`)** supporting **Custom v3** (`koten-parseq-custom-v3.onnx`), **Original NDL Lite** (`parseq-ndl-32x384-tiny-10.onnx`), and **SakanaAI/Metom**, with instant model switching in the docked viewer, pop-out viewer, result popovers, and Settings.
- **Passive Training-Pair Collector (`Save Pair`)** saving verified `(crop.png, labels.jsonl)` pairs to `training_corrections/` for future fine-tuning.
- **Standalone `KotenCropOCR.app` Integration** with one-click launch from Settings.
- **Finder-Backed Attachments System** with expandable left-panel management, unified `+Attachment` upload, smooth scroll/pinch zoom, and offline full-page OCR (`ndlkotenocr-lite`).

> **Important Workspace Boundary:** Always edit `~/Classical Japanese Workbench Local/`. Do not modify archival copies in OneDrive or the separate web-app folder unless explicitly requested.

---

## 2. Repository & File Layout

```text
Classical Japanese Workbench Local/
├── Classical Japanese Workbench.app/   # Built, ad-hoc signed macOS application bundle
├── build.sh                            # Compiles Swift sources, generates AppIcon.icns, bundles & signs .app
├── Package.swift                       # Swift package manifest
├── README.md                           # High-level project README
├── HANDOFF.md                          # This handoff document
├── KOTEN_CROP_OCR_HANDOFF.md           # Handoff for the standalone Koten Crop OCR project
├── Library Sources/                    # Default local Finder folder for attached PDFs & images
├── training_corrections/               # Auto-created folder storing verified (crops/*.png + labels.jsonl) pairs
├── ndlkotenocr-lite/                   # Offline NDL Lab full-page Classical Japanese OCR (RTMDet + PARSeq 32×384 ONNX + .venv)
├── metom/                              # Offline crop recognition workers & models
│   ├── parseq_crop_worker.py           # Dynamic-shape persistent PARSeq ONNX worker (supports 24×384 & 32×384)
│   ├── models/                         # Gitignored custom ONNX weights (koten-parseq-custom-v3.onnx)
│   ├── metom_worker.py                 # Persistent SakanaAI/Metom single-character Kuzushiji worker
│   └── setup_metom.sh                  # One-click Metom installer (~23 MB ViT + isolated .venv)
├── Resources/
│   ├── Info.plist
│   ├── AppIcon.icns
│   └── WebUI/
│       ├── index.html                  # App shell, topbar, panes, and modal containers
│       ├── styles.css                  # Full desk/washi theme, tategaki/yokogaki, sidebar tree, 3-way model switcher & viewer styling
│       ├── app.js                      # Core state, reading canvas, sidebar library & drag-and-drop, editor, search, notes
│       ├── sources.js                  # Attachments library, sidebar tree, docked viewer, zoom, 3-model Inspect & OCR UI, Settings panel
│       ├── ai-agent.js                 # Multi-provider AI Scholar, PDF extraction UI, tool execution & run-checkpoint undo
│       ├── dictionary.js               # Quick-Look popover & full offline MDict dictionary panel
│       ├── export.js                   # Word (.docx), Markdown (.md), and JSON backup export/import
│       └── seed-corpus.js              # Starter classical Japanese texts
└── Sources/ClassicalJapaneseWorkbench/
    ├── main.swift                      # Entry point & `--self-test` / `--generate-icns` CLI flags
    ├── AppDelegate.swift               # Native macOS menu bar, file open handler, graceful shutdown
    ├── MainWindowController.swift      # Main NSWindow, WKWebView, JS↔Swift nativeBridge router, `metomInspectCrop` & `kotenAppLaunch`
    ├── StorageManager.swift            # Thread-safe local persistence (`workbench_state.json`) & rolling daily backups
    ├── SourceLibraryManager.swift      # Finder-organized attachment storage, PDF rendering, folder sync & relocation, `source://` handler
    ├── SourcePopoutWindowController.swift # Detachable secondary macOS window (scroll/pinch zoom + 3-model Inspect switcher)
    ├── KotenOCRService.swift           # Native runner for `ndlkotenocr-lite` (copies inputs to pure-ASCII temp paths)
    ├── ParseqCropService.swift         # Persistent PARSeq ONNX worker manager (`v3` & `ndl_base`), Save Pair storage & `KotenCropOCR.app` launcher
    ├── MetomService.swift              # Crop extraction + unified router for `v3`, `ndl_base`, and `metom` (`metom_worker.py`)
    ├── PDFExtractor.swift              # Native PDFKit page rendering & embedded text extraction
    ├── AIService.swift                 # Native HTTPS multi-provider AI client (Gemini, Claude, OpenAI, OpenRouter, DeepSeek, Grok, Ollama)
    ├── KeychainManager.swift           # macOS Keychain storage for API keys
    ├── DictionaryManager.swift         # Offline MDict folder indexing, lookup routing & `dict://` URL scheme handler
    ├── MDictReader.swift               # Read-only native Swift MDict v2.0 (`.mdx` / `.mdd`) parser
    ├── KanjiNormalizer.swift           # Historical/variant kanji & kana normalization for dictionary lookup
    └── IconGenerator.swift             # Programmatic multi-resolution macOS app icon generator
```

---

## 3. Data Persistence & Compatibility Rules

| Data Type | Local Path / Mechanism | Notes |
| --- | --- | --- |
| Workspace State & Rolling Backups | `~/Library/Application Support/ClassicalJapaneseWorkbench/workbench_state.json` | Stores corpus texts, annotations, notes, comments, folders, UI prefs (including `sourceInspectEngine`: `"v3"` \| `"ndl_base"` \| `"metom"`), and lightweight attachment metadata. Keeps rolling daily backups. |
| Attached Files (PDFs & Images) | `<AppParent>/Library Sources/<Folder>/<Text Title>/` (falls back to `~/Documents/Classical Japanese Workbench Sources/` if installed in `/Applications`; customizable in Settings) | Managed by `SourceLibraryManager.swift`. Automatically relocates files in Finder when a text is renamed, moved to a different folder, or when an attachment is dragged to another text. |
| Fine-Tuned v3 ONNX Weights | `metom/models/koten-parseq-custom-v3.onnx` (gitignored; ~36 MB, `24×384`) | `ParseqCropService.swift` also checks `~/Library/Application Support/KotenCropOCR/models/koten-parseq-custom-v3.onnx` and `~/Koten Crop OCR/models/koten-parseq-custom-v3.onnx` as fallbacks. |
| Saved Training Pairs | `training_corrections/crops/*.png` + `training_corrections/labels.jsonl` | Written by **Save Pair** from any of the 3 Inspect models for future Colab fine-tuning rounds. |
| API Keys | macOS Keychain (`KeychainManager.swift`) | Never written to plain-text files or inside the `.app` bundle. |
| Custom WebView Schemes | `source://` (`SourceSchemeHandler`) and `dict://` (`DictionaryManager`) | Serves local PDF page renders, manuscript images, and MDict entries/assets directly into `WKWebView` with strict CSP (`connect-src 'none'`). |

### Backward-Compatibility Constraint
All user-facing UI labels were renamed from "Primary Sources (`原典`)" to **Attachments**, while **internal JSON schema keys and URL schemes were intentionally preserved** (`doc.witnesses`, `para.sourceRef`, `source://`, `Library Sources` default folder) so existing `workbench_state.json` files and attached Finder folders continue working without migration.

---

## 4. Major Features & Recent Updates

### 4.1 Reading & Editorial Workbench
- **Vertical (`縦書き`) & Horizontal (`横書き`) Reading Modes** with customizable font sizes, ruby/furigana display (`All` / `Hover` / `Off`), inline *warichu* (`割注`), Kanbun *kunten* (`返り点` / `送り仮名` with toggleable `白文` view), *kun-reading* candidates (`[[訓1|訓2]]`), and textual variants (`{{本文|校異}}`).
- **Editorial Layers**: `原文` → optional `書き下し` → parallel `English Translation` pane, with automatic sentence segmentation, 4-color highlights, scholarly **Notes** (exported as Word/Markdown footnotes), and private **Comments**.
- **Export & Backup**: `.docx` (Word with footnotes), `.md` (shared Markdown), and `.json` full library backup/merge.

### 4.2 Attachments System & Left Library Panel
- **Unified `+Attachment` Flow**:
  - Single `+Attachment` button across the left Library panel, Attachments Viewer empty state, and Manage Attachments modal.
  - Backed by `sourceAttachFiles` in `MainWindowController.swift`, which opens a single `NSOpenPanel` restricted to supported viewer formats (**PDF, PNG, JPEG, TIFF, WebP, HEIC, GIF, BMP**, plus image folders) and supports multi-file selection (routing PDFs and images automatically).
- **Expandable Left-Panel Attachments Tree (`app.js`, `sources.js`, `styles.css`)**:
  - Every library item has a `▸ 📎` toggle button (showing the attachment count when files are attached) that expands/collapses a nested list of attachments directly beneath the text item (expanded state persisted in UI prefs).
  - **Click** any attachment row to open that text and jump directly to that attachment in the viewer.
  - **Inline Rename**, **Show in Finder**, **Delete** (with optional Trash prompt), and **Drag-and-Drop** reordering/moving across texts (automatically relocating files in Finder via `sourceRelocateDoc`).
  - **Quick Footer**: `+Attachment` and `⚙` (Manage Attachments modal for `右開き`/`左開き`, folio numbering `1オ/1ウ` vs `p. 1`, page offset, and Finder folder sync).

### 4.3 Docked & Pop-Out Attachments Viewer
- **Smooth Scroll & Trackpad Zoom (`sources.js`, `SourcePopoutWindowController.swift`)**:
  - Smooth live zooming (`25%–500%`) via mouse scroll wheel or trackpad pinch-to-zoom, anchored under the pointer without DOM flicker.
  - Automatically upgrades PDF render resolution (`maxPx=2400` → `3400`) after a 260 ms debounce when zoomed past 155%.
- **Navigation & Layout**: Japanese `右開き` (RTL) and Western `左開き` (LTR) page turning, `見開き` two-page facing spread, 90° rotation, dock left/right, pop-out secondary macOS window (`SourcePopoutWindowController.swift`), and paragraph-to-page pinning + `連動 Sync`.

### 4.4 Offline Classical Japanese OCR & 3-Model Crop Inspector
- **Full-Page OCR (`ndlkotenocr-lite` / `KotenOCRService.swift`)**:
  - One-click **📜 OCR This Page** in the Attachments Viewer (and batch PDF/image extraction in `⇧⌘P`) runs `ndlkotenocr-lite` offline on CPU and appends linked paragraphs.
  - Copies inputs to pure-ASCII temporary paths to avoid `ndlkotenocr-lite` non-ASCII path warnings.
- **3-Model Drag-Box Crop Inspector (`🔍 Inspect` / `MetomService.swift` + `ParseqCropService.swift`)**:
  - Drag a box around 1 character or a short vertical/horizontal strip in either the docked viewer or pop-out window. Only the selected model runs, and your model selection persists across sessions (`sourceInspectEngine`):
    1. **Custom v3 (`v3`)** — Fine-tuned PARSeq model (`koten-parseq-custom-v3.onnx`, `24×384`, trained 2026-12-06 in `Koten Crop OCR`). Benchmarks: full lines CER **8.00%** (down from 21.58%), vertical short crops CER **18.50%** / exact match **62.8%**, single-char exact match **71.9%**, auto-orientation short crops CER **18.28%**.
    2. **Original NDL Lite (`ndl_base`)** — Stock `ndlkotenocr-lite` PARSeq recognizer (`parseq-ndl-32x384-tiny-10.onnx`, `32×384`), covering both *kuzushiji* and *kaisho*/*kanbun*.
    3. **SakanaAI/Metom (`metom`)** — Single-character *kuzushiji* Vision Transformer (~23 MB, Apache 2.0) returning ranked Top-K cursive candidates with confidence bars (one-click in-app setup via `metom/setup_metom.sh`).
  - **Dynamic Worker Switching**: `metom/parseq_crop_worker.py` inspects the ONNX input tensor shape dynamically (`24×384` vs `32×384`), and `ParseqCropService` automatically restarts the warm persistent worker whenever you switch between `v3` and `ndl_base`.
  - **Switching & Comparing**: A 3-way segmented control (**Custom v3** | **NDL Lite** | **Metom**) is available in the docked Inspect banner, the pop-out toolbar, and directly inside open result popovers (switching inside an open popover immediately re-runs recognition on the same crop).
  - **Actions & Training Collector**: Every result supports one-click MDict lookup (`辞書`), `Insert` (into the active editor or clipboard), and **Save Pair** (writes crop PNG + verified ground-truth label to `training_corrections/`).
  - **Settings Panel (`Settings → Attachments & Offline Manuscript AI`)**: Shows offline readiness for all 3 models, default model dropdown, `Pairs Folder (N)` button, and an **Open KotenCropOCR.app ↗** launcher when `~/Koten Crop OCR/build/KotenCropOCR.app` (or `/Applications/KotenCropOCR.app`) is present.

### 4.5 Offline Dictionaries & AI Agent
- **MDict Engine**: Read-only native Swift parser for `.mdx`/`.mdd` dictionaries with Quick-Look (`⌘D`), full panel (`⌥⌘D`), and historical kanji/kana normalization.
- **AI Agent**: Supports 7+ providers plus local Ollama, live model discovery, before/after edit confirmation modal (with optional Auto-Allow), and one-click **Undo All Changes in Run** checkpointing.

---

## 5. Build, Test & Verification Workflow

Run all commands from `~/Classical Japanese Workbench Local/`:

```bash
# 1. Build, generate AppIcon.icns, assemble bundle, strip xattrs, and ad-hoc sign
./build.sh

# 2. Run built-in native + WebUI self-test (verifies corpus, providers, PDFKit, AI undo, docx zip, storage)
"./Classical Japanese Workbench.app/Contents/MacOS/ClassicalJapaneseWorkbench" --self-test

# 3. Optional protocol check for the PARSeq crop worker
ndlkotenocr-lite/.venv/bin/python metom/parseq_crop_worker.py --protocol-test

# 4. Optional quick JS parse check (macOS built-in JavaScriptCore; ReferenceError on `window` means syntax parsed cleanly)
/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc Resources/WebUI/sources.js
/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc Resources/WebUI/app.js
```

Expected self-test output:
```text
SELF_TEST_OK: corpus=4, providers=8, pdfPagePngChars=..., sysPromptChars=..., toolParse=1, aiRunUndoOk=1, docxZip=1 (...), savedStateChars=...
```

After rebuilding, quit and reopen **`Classical Japanese Workbench.app`** to load the new binary and `Resources/WebUI` assets.

---

## 6. Known Notes & Future Considerations

- **Git Branch Status**: Current work is committed on `test/parseq-crop-inspector` (`0e65377`) with `main` untouched at `b84d3d1`. Ready to merge into `main` once validated on live manuscripts.
- **Large Weights Excluded from Git**: `metom/models/` is listed in `.gitignore` so `koten-parseq-custom-v3.onnx` (36 MB) is never committed. To upgrade to a future `v4` model, drop the new `.onnx` file into `metom/models/` (or `~/Koten Crop OCR/models/`) and update the model filename/path in `ParseqCropService.swift`.
- **Swift Compiler Warning**: `AIService.swift:730` emits a benign Swift 5 `@Sendable` closure capture warning (`AIService` not conforming to `Sendable`); does not affect compilation or runtime.
- **Self-Test Sandbox Notice**: When running `--self-test` from a sandboxed terminal, macOS may print `sandbox_extension_issue_file_to_process failed ... (Operation not permitted)` on stderr while still completing `SELF_TEST_OK` with exit code `0`.
- **Potential Next Enhancements**:
  - Merge `test/parseq-crop-inspector` into `main` after live manuscript testing.
  - Dragging external PDF/image files directly from macOS Finder onto a library item in the left panel to attach them.
  - Optional keyboard shortcuts for attachment viewer zoom (`⌘+`/`⌘−` when viewer is focused) or page turning from the main reading pane.
