# Classical Japanese Workbench (macOS)

A standalone, local-first native macOS application (Apple Silicon `arm64`) for reading, parsing, annotating, and translating premodern Japanese and Kanbun texts.

## Key Features

- **Vertical *Tategaki* Reading Studio**:
  - One-directional editorial pipeline: **`原文` → [Optional `書き下し`] → `English Translation`**.
  - Furigana (`漢字（ふりがな）` / `漢字(ふりがな)`), *kun-reading* candidates (`[[訓1|訓2]]`), and witness variants (`{{本文|校異}}`).
  - Automatic sentence segmentation on `。`, bidirectional highlight-to-note linking, 4-color highlights, exported scholarly **Notes** (`.docx` / `.md` footnotes), and private **Comments**.
  - Seamless full-size macOS window chrome, draggable panel borders, and customizable furigana display (`All` / `Hover` / `Off`).
- **Built-In Offline MDict (`.mdx` / `.mdd`) Dictionaries**:
  - Strictly read-only native Swift MDict v2.0 engine (`MDictReader.swift`, `DictionaryManager.swift`) supporting `.mdx`, multi-part `.mdd`, companion `.css`, and `@LINK=` redirects.
  - Select any word and click **Lookup** (`⌘D`) for a draggable Quick-Look popover, or press `⌥⌘D` for the full Dictionary panel with live prefix suggestions and priority management.
- **Multi-Provider AI Scholar, PDF Extractor & In-App Agent**:
  - Supports **Google Gemini** ([docs](https://aistudio.google.com/docs/models)), **Anthropic Claude** ([docs](https://platform.claude.com/docs/en/models/overview)), **OpenAI** ([docs](https://developers.openai.com/api/docs/models)), **OpenRouter**, **DeepSeek** ([docs](https://api-docs.deepseek.com/updates/)), **xAI Grok** ([docs](https://docs.x.ai/developers/models)), and **Custom / Local Ollama** OpenAI-compatible endpoints, with live `/models` discovery.
  - API keys are stored exclusively in **macOS Keychain** (`KeychainManager.swift`)—never inside the `.app` bundle or plain-text files.
  - **PDF-to-`原文` Extraction (`⇧⌘P`)**: Renders scanned or digital PDF pages via macOS `PDFKit` (`PDFExtractor.swift`) and transcribes vertical Classical Japanese / Kanbun directly into workbench paragraphs.
  - **One-Click Sentence Drafting**: `✦ AI Draft` buttons in the Sentence Editor generate scholarly `書き下し` or `English` for the active sentence.
  - **Edit Safety & VS Code-Style Run Undo**: Shows a before/after confirmation pop-up whenever AI proposes text edits (with an **Auto-Allow AI Edits** toggle in Settings `⌘,`), and records a pre-run checkpoint so **↶ Undo All Changes in Run** reverts every edit from an AI run in a single click.

## Launching & Building

1. Copy **`Classical Japanese Workbench.app`** outside OneDrive into **`/Applications`** and open it.
2. To rebuild from source on Apple Silicon:
   ```bash
   ./build.sh
   ```

## Local Data Location

All texts, UI preferences, dictionary folder links, and 15 rolling daily backups are stored locally in:
`~/Library/Application Support/ClassicalJapaneseWorkbench/`

## Downloads

Ready-to-install Mac and Windows versions: [`xxbroger/classical-japanese-workbench-releases`](https://github.com/xxbroger/classical-japanese-workbench-releases).
The Windows app and the interface shared by both apps are in [`xxbroger/classical-japanese-workbench-web`](https://github.com/xxbroger/classical-japanese-workbench-web).

## Licence and credits

The software is open source under the [MIT License](LICENSE), © 2026 the author of Classical Japanese
Workbench. You may use, copy, change and share it, as long as the copyright notice and licence are kept.

The components by others that the app includes (NDL古典籍OCR-Lite, SakanaAI/Metom, Python and its packages,
and others) keep their own licences, and the built-in sample texts' transcriptions and translations are under
CC BY-SA 4.0: see [`Resources/WebUI/THIRD-PARTY-NOTICES.txt`](Resources/WebUI/THIRD-PARTY-NOTICES.txt).
The OCR models, the personal fine-tuned model and dictionaries are not part of this repository.

The texts, translations and notes you create with the software are yours.

## How to cite

If the software helped your research, please cite it. GitHub's **Cite this repository** button (from
[`CITATION.cff`](CITATION.cff)) gives ready-made APA and BibTeX entries, for example:

> Classical Japanese Workbench (version X.Y.Z) [Computer software]. 2026.
> https://github.com/xxbroger/classical-japanese-workbench-releases

Questions and problems: open an issue on the
[releases repository](https://github.com/xxbroger/classical-japanese-workbench-releases/issues).
