# Classical Japanese Workbench (Local macOS App) — Handoff Document

**Last Updated:** 2026-12-06  
**Project Root:** `~/Classical Japanese Workbench Local/`  
**Target Platform:** macOS (Apple Silicon `arm64`, native Swift 5 + `WKWebView`, 100% offline-first)  
**App Bundle:** `~/Classical Japanese Workbench Local/Classical Japanese Workbench.app`

---

## 1. Current Status

The standalone macOS app is built, ad-hoc signed, and passing its built-in verification suite (`--self-test`: `SELF_TEST_OK`). All recent updates from the web app, offline Classical Japanese OCR (`ndlkotenocr-lite`), single-character Kuzushiji inspection (`SakanaAI/Metom`), and the Finder-backed **Attachments** system (with expandable left-panel management, unified `+Attachment` upload, and smooth scroll/pinch zoom) are integrated and live in the current build.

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
├── Library Sources/                    # Default local Finder folder for attached PDFs & images
├── ndlkotenocr-lite/                   # Offline NDL Lab full-page Classical Japanese OCR (RTMDet + PARSeq ONNX)
├── metom/                              # Offline SakanaAI/Metom single-character Kuzushiji classifier (Python worker + .venv)
├── Resources/
│   ├── Info.plist
│   ├── AppIcon.icns
│   └── WebUI/
│       ├── index.html                  # App shell, topbar, panes, and modal containers
│       ├── styles.css                  # Full desk/washi theme, tategaki/yokogaki, sidebar tree & viewer styling
│       ├── app.js                      # Core state, reading canvas, sidebar library & drag-and-drop, editor, search, notes
│       ├── sources.js                  # Attachments library, sidebar expandable tree, docked viewer, zoom, Metom & OCR UI
│       ├── ai-agent.js                 # Multi-provider AI Scholar, PDF extraction UI, tool execution & run-checkpoint undo
│       ├── dictionary.js               # Quick-Look popover & full offline MDict dictionary panel
│       ├── export.js                   # Word (.docx), Markdown (.md), and JSON backup export/import
│       └── seed-corpus.js              # Starter classical Japanese texts
└── Sources/ClassicalJapaneseWorkbench/
    ├── main.swift                      # Entry point & `--self-test` / `--generate-icns` CLI flags
    ├── AppDelegate.swift               # Native macOS menu bar, file open handler, graceful shutdown
    ├── MainWindowController.swift      # Main NSWindow, WKWebView, JS↔Swift nativeBridge router, file pickers
    ├── StorageManager.swift            # Thread-safe local persistence (`workbench_state.json`) & rolling daily backups
    ├── SourceLibraryManager.swift      # Finder-organized attachment storage, PDF rendering, folder sync & relocation, `source://` handler
    ├── SourcePopoutWindowController.swift # Detachable secondary macOS window for Attachments Viewer (with scroll/pinch zoom + Metom)
    ├── KotenOCRService.swift           # Native runner for `ndlkotenocr-lite` (copies inputs to pure-ASCII temp paths)
    ├── MetomService.swift              # Manages warm offline Python worker (`metom/metom_worker.py`) & one-click `setup_metom.sh`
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
| Workspace State & Rolling Backups | `~/Library/Application Support/ClassicalJapaneseWorkbench/workbench_state.json` | Stores corpus texts, annotations, notes, comments, folders, UI prefs, and lightweight attachment metadata (never embeds binary PDFs/images). Keeps rolling daily backups. |
| Attached Files (PDFs & Images) | `<AppParent>/Library Sources/<Folder>/<Text Title>/` (falls back to `~/Documents/Classical Japanese Workbench Sources/` if installed in `/Applications`; customizable in Settings) | Managed by `SourceLibraryManager.swift`. Automatically relocates files in Finder when a text is renamed, moved to a different folder, or when an attachment is dragged to another text. |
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
  - **Inline Rename**: Double-click an attachment name or click the hover `✎` button (`Enter` to save, `Esc` to cancel).
  - **Show in Finder**: Hover folder icon highlights the exact file/folder in macOS Finder.
  - **Delete**: Hover `✕` removes the attachment (with an optional prompt to move the Finder file to Trash).
  - **Drag and Drop**: Drag attachment rows vertically to reorder within a text, or drag onto another text (or its attachment drawer) to move the attachment across texts—automatically relocating the file in Finder via `sourceRelocateDoc`.
  - **Quick Footer**: `+Attachment` and `⚙` (opens full Manage Attachments modal for `右開き`/`左開き`, folio numbering `1オ/1ウ` vs `p. 1`, page offset, and Finder folder sync).

### 4.3 Docked & Pop-Out Attachments Viewer
- **Smooth Scroll & Trackpad Zoom (`sources.js`, `SourcePopoutWindowController.swift`)**:
  - Supports smooth live zooming (`25%–500%`) via **mouse scroll wheel** or **trackpad pinch-to-zoom** (`wheel` + WebKit `gesturestart`/`gesturechange`/`gestureend`), anchored under the pointer coordinates without DOM flicker.
  - Automatically upgrades PDF render resolution (`maxPx=2400` → `3400`) after a 260 ms debounce when zoomed past 155%.
  - Flex container uses `margin: auto` on the spread wrapper so zoomed images remain centered when small and scroll cleanly to all four edges when enlarged.
- **Navigation & Layout**: Supports Japanese `右開き` (RTL) and Western `左開き` (LTR) page turning, `見開き` two-page facing spread, 90° rotation, dock left/right, pop-out secondary macOS window (`SourcePopoutWindowController.swift`), and paragraph-to-page pinning + `連動 Sync`.

### 4.4 Offline Classical Japanese OCR & Kuzushiji AI
- **Full-Page OCR (`ndlkotenocr-lite` / `KotenOCRService.swift`)**:
  - One-click **📜 OCR This Page** in the Attachments Viewer (and batch PDF/image extraction in `⇧⌘P`) runs `ndlkotenocr-lite` offline on CPU and appends linked paragraphs.
  - Copies inputs to pure-ASCII temporary paths to avoid `ndlkotenocr-lite` non-ASCII path warnings.
- **Single-Character Kuzushiji Inspector (`SakanaAI/Metom` / `MetomService.swift`)**:
  - **🔍 くずし字** toggle in both docked and pop-out viewers lets you drag a box around any single cursive character to get ranked Top-K candidates with confidence bars, one-click MDict lookup (`辞書`), and one-click `Insert` (or copy).
  - One-click in-app setup (`metom/setup_metom.sh`) caches the ~23 MB Vision Transformer locally in an isolated `.venv` for 100% offline inference via a persistent warm Python worker (`metom/metom_worker.py`).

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

# 3. Optional quick JS parse check (macOS built-in JavaScriptCore; ReferenceError on `window` means syntax parsed cleanly)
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

- **Swift Compiler Warning**: `AIService.swift:730` emits a benign Swift 5 `@Sendable` closure capture warning (`AIService` not conforming to `Sendable`); does not affect compilation or runtime.
- **Self-Test Sandbox Notice**: When running `--self-test` from a sandboxed terminal, macOS may print `sandbox_extension_issue_file_to_process failed ... (Operation not permitted)` on stderr while still completing `SELF_TEST_OK` with exit code `0`.
- **Potential Next Enhancements**:
  - Dragging external PDF/image files directly from macOS Finder onto a library item in the left panel to attach them.
  - Optional keyboard shortcuts for attachment viewer zoom (`⌘+`/`⌘−` when viewer is focused) or page turning from the main reading pane.
  - Optional right-click context menus on sidebar attachment rows in addition to hover action buttons.
