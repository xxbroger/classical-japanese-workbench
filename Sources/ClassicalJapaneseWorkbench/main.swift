import AppKit
import Foundation
import JavaScriptCore

let args = CommandLine.arguments

if let idx = args.firstIndex(of: "--generate-icns"), idx + 1 < args.count {
    let destURL = URL(fileURLWithPath: args[idx + 1])
    do {
        try IconGenerator.exportIcnsFile(to: destURL)
        exit(0)
    } catch {
        fputs("Failed to export icns: \(error)\n", stderr)
        exit(1)
    }
}

// Release signing helpers for release.sh (see UpdateManager)
if let idx = args.firstIndex(of: "--release-keygen"), idx + 1 < args.count {
    exit(UpdateManager.cliKeygen(keyPath: args[idx + 1]))
}
if let idx = args.firstIndex(of: "--release-pubkey"), idx + 1 < args.count {
    exit(UpdateManager.cliPublicKey(keyPath: args[idx + 1]))
}
if let idx = args.firstIndex(of: "--release-sign"), idx + 2 < args.count {
    exit(UpdateManager.cliSign(keyPath: args[idx + 1], filePath: args[idx + 2]))
}

if args.contains("--self-test") {
    func selfTestCheck(_ cond: Bool, _ msg: String) {
        if !cond {
            fputs("SELF_TEST_FAIL: \(msg)\n", stderr)
            exit(1)
        }
    }

    guard let webUIDir = MainWindowController.resolveWebUIDirectory() else {
        fputs("SELF_TEST_FAIL: WebUI directory not found\n", stderr)
        exit(1)
    }
    do {
        let assembled = try MainWindowController.assembleBundledHTML(from: webUIDir)
        selfTestCheck(assembled.contains("Classical Japanese Workbench"), "Missing app title in assembled HTML")
        selfTestCheck(!assembled.contains("firebase-config.js"), "Unexpected firebase-config.js in assembled HTML")
        selfTestCheck(!assembled.contains("authOverlay"), "Unexpected authOverlay in assembled HTML")

        // Verify JS syntax & core workbench engine in in-process JavaScriptCore
        let ctx = JSContext()!
        var jsException: String?
        ctx.exceptionHandler = { _, exc in
            jsException = exc?.toString() ?? "Unknown JS error"
        }

        // Minimal DOM stubs so seed-corpus.js + export.js + app.js parse and run cleanly in JSC
        ctx.evaluateScript("""
        var window = this;
        window.__IS_NATIVE_MAC_APP__ = true;
        window.addEventListener = function() {};
        window.getSelection = function() { return { isCollapsed: true, rangeCount: 0, removeAllRanges: function(){} }; };
        var localStorage = { getItem: function(){ return null; }, setItem: function(){} };
        function stubElement() {
            return {
                style: { setProperty: function(){} },
                dataset: {},
                value: "",
                classList: { add: function(){}, remove: function(){}, toggle: function(){ return false; }, contains: function(){ return false; } },
                addEventListener: function() {},
                appendChild: function(c) { return c; },
                setAttribute: function() {},
                remove: function() {},
                scrollIntoView: function() {},
                focus: function() {},
                select: function() {},
                setSelectionRange: function() {},
                querySelector: function() { return null; },
                querySelectorAll: function() { return []; },
                getBoundingClientRect: function() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
                innerHTML: "",
                textContent: ""
            };
        }
        var document = {
            documentElement: { style: { setProperty: function(){} } },
            body: stubElement(),
            activeElement: null,
            addEventListener: function() {},
            querySelector: function() { return null; },
            querySelectorAll: function() { return []; },
            createElement: function() { return stubElement(); },
            getElementById: function() { return stubElement(); }
        };
        function requestAnimationFrame(fn) {}
        function setTimeout(fn, ms) { return 1; }
        function clearTimeout(id) {}
        function alert(msg) { window.__LAST_ALERT__ = msg; }
        function confirm(msg) { return true; }
        function prompt(msg, defVal) { return defVal || ""; }
        function TextEncoder() {}
        TextEncoder.prototype.encode = function(str) {
            var utf8 = unescape(encodeURIComponent(str));
            var arr = new Uint8Array(utf8.length);
            for (var i = 0; i < utf8.length; i++) arr[i] = utf8.charCodeAt(i);
            return arr;
        };
        function btoa(bin) { return "BASE64_OK_" + bin.length; }
        """)

        let seedJs = try String(contentsOf: webUIDir.appendingPathComponent("seed-corpus.js"), encoding: .utf8)
        let exportJs = try String(contentsOf: webUIDir.appendingPathComponent("export.js"), encoding: .utf8)
        let dictJs = try String(contentsOf: webUIDir.appendingPathComponent("dictionary.js"), encoding: .utf8)
        let aiAgentJs = try String(contentsOf: webUIDir.appendingPathComponent("ai-agent.js"), encoding: .utf8)
        let sourcesJs = try String(contentsOf: webUIDir.appendingPathComponent("sources.js"), encoding: .utf8)
        let memosJs = try String(contentsOf: webUIDir.appendingPathComponent("memos.js"), encoding: .utf8)
        let aiImportJs = try String(contentsOf: webUIDir.appendingPathComponent("ai-import.js"), encoding: .utf8)
        let appJs = try String(contentsOf: webUIDir.appendingPathComponent("app.js"), encoding: .utf8)

        ctx.evaluateScript(seedJs)
        ctx.evaluateScript(exportJs)
        ctx.evaluateScript(dictJs)
        ctx.evaluateScript(aiAgentJs)
        ctx.evaluateScript(sourcesJs)
        ctx.evaluateScript(memosJs)
        ctx.evaluateScript(aiImportJs)
        ctx.evaluateScript(appJs)

        if let err = jsException {
            fputs("SELF_TEST_JS_ERROR: \(err)\n", stderr)
            exit(1)
        }

        // Verify AI Keychain (isolated test mode), multi-provider config, PDFKit page rendering, & Run-Level Undo
        _ = KeychainManager.shared.saveKey("sk-test-1234567890", for: "openai")
        let aiCfg = AIService.shared.getConfigPayload()
        let provCount = (aiCfg["providers"] as? [[String: Any]])?.count ?? 0
        selfTestCheck(provCount == 9, "Expected 9 AI providers, got \(provCount)")
        selfTestCheck(KeychainManager.shared.maskedPreview(for: "openai") == "sk-t••••7890", "Unexpected Keychain maskedPreview")
        selfTestCheck(MetomService.shared.runProtocolSelfTest(), "MetomService protocol self-test failed")
        selfTestCheck(ParseqCropService.shared.runProtocolSelfTest(), "ParseqCropService protocol self-test failed")

        // Verify PDFKit extractor on a generated 1-page Classical Japanese PDF
        let tmpPdfURL = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("cjw_selftest_sample.pdf")
        var mediaBox = CGRect(x: 0, y: 0, width: 400, height: 300)
        if let consumer = CGDataConsumer(url: tmpPdfURL as CFURL),
           let pdfCtx = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) {
            pdfCtx.beginPDFPage(nil)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: pdfCtx, flipped: false)
            let sampleStr = NSAttributedString(string: "日本霊異記。古京薬師寺沙門景戒録す。", attributes: [.font: NSFont.systemFont(ofSize: 18)])
            sampleStr.draw(at: NSPoint(x: 36, y: 200))
            NSGraphicsContext.restoreGraphicsState()
            pdfCtx.endPDFPage()
            pdfCtx.closePDF()
        }
        let pdfMeta = try PDFExtractor.inspectPDF(at: tmpPdfURL)
        let pdfPages = try PDFExtractor.extractPages(at: tmpPdfURL, startPage: 1, endPage: 1, renderImages: true)
        try? FileManager.default.removeItem(at: tmpPdfURL)
        selfTestCheck((pdfMeta["pageCount"] as? Int) == 1, "Expected 1 PDF page")
        selfTestCheck(pdfPages.count == 1 && !pdfPages[0].pngBase64.isEmpty, "Expected rendered PDF image")

        if args.contains("--test-dict") {
            let listPayload = DictionaryManager.shared.getDictionaryListPayload()
            let dicts = (listPayload["dictionaries"] as? [[String: Any]]) ?? []
            let lookup1 = DictionaryManager.shared.lookup(query: "あはれ")
            let results1 = (lookup1["results"] as? [[String: Any]]) ?? []
            let lookup2 = DictionaryManager.shared.lookup(query: "霊異(れいい)")
            let results2 = (lookup2["results"] as? [[String: Any]]) ?? []
            let sugs = DictionaryManager.shared.suggest(prefix: "あは", limit: 8)
            var cssChecked = false
            for d in dicts {
                if let id = d["id"] as? String, (d["hasCss"] as? Bool) == true {
                    if let name = d["name"] as? String, name.contains("広辞苑") {
                        if let asset = DictionaryManager.shared.resolveAsset(dictId: id, relativePath: "gcy.css") {
                            cssChecked = asset.data.count > 0
                        }
                    }
                }
            }
            print("DICT_TEST_OK: loadedDicts=\(dicts.count), hits('あはれ')=\(results1.count), hits('霊異(れいい)')=\(results2.count), suggestions('あは')=\(sugs.prefix(5).joined(separator: ",")), kojienCss=\(cssChecked)")
        }

        if let mIdx = args.firstIndex(of: "--test-merge-json"), mIdx + 1 < args.count {
            let mergeStr = try String(contentsOfFile: args[mIdx + 1], encoding: .utf8)
            ctx.setObject(mergeStr, forKeyedSubscript: "__MERGE_TEST_JSON__" as NSString)
            ctx.evaluateScript("window.applyImportedJsonString(__MERGE_TEST_JSON__);")
            if let err = jsException {
                fputs("SELF_TEST_MERGE_ERROR: \(err)\n", stderr)
                exit(1)
            }
        }

        let summaryJson = ctx.evaluateScript("""
        (function() {
            var doc0 = getActiveDoc();
            var para0Id = doc0.paragraphs[0].id;
            var fnBefore = buildDocumentFootnotes(doc0).length;
            activeSelection = { paraId: para0Id, idx: 0 };
            addFootnoteForActiveSentence();
            var fnAfterAdd = buildDocumentFootnotes(getActiveDoc()).length;
            requestUndo();
            var fnAfterUndo = buildDocumentFootnotes(getActiveDoc()).length;
            requestRedo();
            var fnAfterRedo = buildDocumentFootnotes(getActiveDoc()).length;
            // Verify AI System Prompt, <tool_call> parser, and VS Code-style Run-Level Undo rollback
            var sysPromptLen = buildWorkbenchSystemPrompt().length;
            var parsedTool = extractToolCallsFromText('Hello <tool_call>{"tool":"lookup_dictionary","args":{"query":"霊異"}}</tool_call>');
            var corpusBeforeRun = state.corpus.length;
            var runId = beginAiRunCheckpoint('Test Multi-Edit AI Run');
            setAutoAllowAiEdits(true);
            state.corpus.push(normalizeDocSchema({ id: 'ai_temp_doc', title: 'AI Created Text', paragraphs: [{ id: 'p1', primaryText: '仮の本文なり。' }] }));
            aiState.runCheckpoints[runId].edits.push({ summary: 'Created AI doc' });
            aiState.runCheckpoints[runId].edits.push({ summary: 'Edited sentence' });
            finalizeAiRunCheckpoint(runId);
            var corpusDuringRun = state.corpus.length;
            undoAiRunChanges(runId);
            var corpusAfterRunUndo = state.corpus.length;
            setAutoAllowAiEdits(false);

            var docxBytes = buildDocxUint8Array(getActiveDoc());
            var mdStr = buildMarkdownExportString(getActiveDoc());
            return JSON.stringify({
                activeDocId: activeDocId,
                corpusCount: state.corpus.length,
                folders: getAllLibraryFolderPaths(),
                fnBefore: fnBefore,
                fnAfterAdd: fnAfterAdd,
                fnAfterUndo: fnAfterUndo,
                fnAfterRedo: fnAfterRedo,
                sysPromptLen: sysPromptLen,
                parsedToolCount: parsedTool.calls.length,
                aiRunUndoOk: (corpusDuringRun === corpusBeforeRun + 1 && corpusAfterRunUndo === corpusBeforeRun),
                docxZipHeader: (docxBytes[0] === 0x50 && docxBytes[1] === 0x4B),
                docxByteCount: docxBytes.length,
                mdCharCount: mdStr.length,
                stateJson: JSON.stringify(state)
            });
        })();
        """)?.toString() ?? "{}"

        if let err = jsException {
            fputs("SELF_TEST_RUN_ERROR: \(err)\n", stderr)
            exit(1)
        }

        guard let data = summaryJson.data(using: .utf8),
              let parsed = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let stateJson = parsed["stateJson"] as? String else {
            fputs("SELF_TEST_PARSE_ERROR\n", stderr)
            exit(1)
        }

        // Verify native StorageManager atomic disk persistence + rolling backups
        StorageManager.shared.saveStateJson(stateJson)
        StorageManager.shared.savePreferencesJson("{\"activeDocId\":\"01.01\"}")
        StorageManager.shared.flushPendingWrites()

        let reloaded = StorageManager.shared.loadBootPayload()
        let loadedStateLen = (reloaded["stateJson"] as? String)?.count ?? 0
        print("SELF_TEST_OK: corpus=\(parsed["corpusCount"] ?? 0), providers=\(provCount), pdfPagePngChars=\(pdfPages[0].pngBase64.count), sysPromptChars=\(parsed["sysPromptLen"] ?? 0), toolParse=\(parsed["parsedToolCount"] ?? 0), aiRunUndoOk=\(parsed["aiRunUndoOk"] ?? false), docxZip=\(parsed["docxZipHeader"] ?? false) (\(parsed["docxByteCount"] ?? 0) bytes), savedStateChars=\(loadedStateLen)")
        exit(0)
    } catch {
        fputs("SELF_TEST_EXCEPTION: \(error)\n", stderr)
        exit(1)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
