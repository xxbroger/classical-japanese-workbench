import AppKit
import UniformTypeIdentifiers
import WebKit

/// Custom WKWebView subclass ensuring clean first-responder behavior on macOS.
final class WorkbenchWebView: WKWebView {
    override var acceptsFirstResponder: Bool { true }
}

/// Serves read-only companion CSS, icons, and `.mdd` media/gaiji assets for `dict://<dictId>/<path>`.
final class DictSchemeHandler: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url,
              let dictId = url.host,
              !dictId.isEmpty else {
            urlSchemeTask.didFailWithError(NSError(domain: "DictSchemeHandler", code: 400))
            return
        }
        let relPath = url.path
        if let asset = DictionaryManager.shared.resolveAsset(dictId: dictId, relativePath: relPath) {
            let response = URLResponse(
                url: url,
                mimeType: asset.mimeType,
                expectedContentLength: asset.data.count,
                textEncodingName: asset.mimeType.contains("utf-8") ? "utf-8" : nil
            )
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didReceive(asset.data)
            urlSchemeTask.didFinish()
        } else {
            let empty = Data()
            let response = HTTPURLResponse(
                url: url,
                statusCode: 404,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "text/plain"]
            ) ?? URLResponse(url: url, mimeType: "text/plain", expectedContentLength: 0, textEncodingName: nil)
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didReceive(empty)
            urlSchemeTask.didFinish()
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // Synchronous in-memory/local read; nothing to cancel.
    }
}

extension NSColor {
    /// The colour around the page: `--bg-app` in styles.css, for the light and the dark appearance.
    /// It shows behind the web view while it loads and when a scroll bounces past the edge, so it has
    /// to match the stylesheet or a different colour flashes at the window's edges.
    static let cjwChromeBackground = NSColor(name: nil) { appearance in
        if appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua {
            return NSColor(srgbRed: 0x1e / 255.0, green: 0x20 / 255.0, blue: 0x1c / 255.0, alpha: 1.0)
        }
        return NSColor(srgbRed: 0xec / 255.0, green: 0xee / 255.0, blue: 0xea / 255.0, alpha: 1.0)
    }
}

/// Settings › Appearance: follow the Mac ("auto"), or always light or dark. The choice is saved as
/// `appearance` in preferences.json with the other interface preferences. Setting the app's appearance
/// is enough: the web view reports it to the stylesheet (prefers-color-scheme), and dialogs follow too.
/// The Attachments window sets its own appearance and is not affected.
enum AppAppearance {
    static func apply(_ mode: String?) {
        switch mode {
        case "light": NSApp.appearance = NSAppearance(named: .aqua)
        case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
        default: NSApp.appearance = nil
        }
    }

    /// Called before the first window is made, so the window doesn't open in the wrong appearance.
    static func applySaved() {
        guard let data = try? Data(contentsOf: StorageManager.shared.preferencesFileURL),
              let prefs = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        apply(prefs["appearance"] as? String)
    }
}

final class MainWindowController: NSWindowController, NSWindowDelegate, WKScriptMessageHandlerWithReply, WKUIDelegate, WKNavigationDelegate {
    private(set) var webView: WorkbenchWebView!
    private var isPageLoaded = false
    private var pendingImportedJsonStrings: [String] = []
    private let dictSchemeHandler = DictSchemeHandler()
    private let sourceSchemeHandler = SourceSchemeHandler()
    private let dictQueue = DispatchQueue(label: "edu.berkeley.local.ClassicalJapaneseWorkbench.dict", qos: .userInitiated)
    private let sourceQueue = DispatchQueue(label: "edu.berkeley.local.ClassicalJapaneseWorkbench.sources", qos: .userInitiated)
    private var activeAITasks: [UUID: Task<Void, Never>] = [:]
    private var sourcePopoutController: SourcePopoutWindowController?
    private var editorPopout: EditorPopoutWindowController?
    private var editorPopoutStateJSON: String?
    private var editorPopoutFocus: [String: Any]?

    init() {
        let screenRect = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width = min(max(1260, screenRect.width * 0.86), 1680)
        let height = min(max(800, screenRect.height * 0.86), 1060)
        let frame = NSRect(
            x: screenRect.midX - width / 2,
            y: screenRect.midY - height / 2,
            width: width,
            height: height
        )

        let styleMask: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
        let win = NSWindow(contentRect: frame, styleMask: styleMask, backing: .buffered, defer: false)
        win.title = "Classical Japanese Workbench"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.isMovableByWindowBackground = false
        win.minSize = NSSize(width: 920, height: 600)
        win.backgroundColor = .cjwChromeBackground
        win.setFrameAutosaveName("ClassicalJapaneseWorkbenchMainWindow")

        super.init(window: win)
        win.delegate = self

        setupWebView()
        loadLocalWebUI()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    /// The Settings row of a local CLI provider sends its binary path as `cliPath` with `provider`.
    static func cliPathArgument(_ body: [String: Any], for providerId: String) -> String? {
        guard (body["provider"] as? String) == providerId else { return nil }
        return body["cliPath"] as? String
    }

    private func setupWebView() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.setURLSchemeHandler(dictSchemeHandler, forURLScheme: "dict")
        config.setURLSchemeHandler(sourceSchemeHandler, forURLScheme: "source")

        let contentController = WKUserContentController()
        contentController.addScriptMessageHandler(self, contentWorld: .page, name: "workbench")

        let flagScript = WKUserScript(
            source: "window.__IS_NATIVE_MAC_APP__ = true;",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        contentController.addUserScript(flagScript)
        config.userContentController = contentController

        webView = WorkbenchWebView(frame: window?.contentView?.bounds ?? .zero, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsMagnification = false
        webView.underPageBackgroundColor = .cjwChromeBackground

        window?.contentView = webView
    }

    static func resolveWebUIDirectory() -> URL? {
        let fm = FileManager.default

        // 1. Inside .app bundle: Contents/Resources/WebUI
        if let resURL = Bundle.main.resourceURL {
            let bundled = resURL.appendingPathComponent("WebUI", isDirectory: true)
            if fm.fileExists(atPath: bundled.appendingPathComponent("index.html").path) {
                return bundled
            }
        }

        // 2. Relative to executable during local Swift builds
        let execDir = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
        let candidates = [
            execDir.appendingPathComponent("../Resources/WebUI", isDirectory: true),
            execDir.appendingPathComponent("../../Resources/WebUI", isDirectory: true),
            execDir.appendingPathComponent("../../../Resources/WebUI", isDirectory: true),
            URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent("Resources/WebUI", isDirectory: true)
        ]
        for candidate in candidates {
            let standardized = candidate.standardizedFileURL
            if fm.fileExists(atPath: standardized.appendingPathComponent("index.html").path) {
                return standardized
            }
        }
        return nil
    }

    /// Reads the modular WebUI files directly in the native process and assembles a self-contained HTML payload.
    /// Loading via `loadHTMLString` avoids macOS FileProvider sandbox-extension restrictions when running from CloudStorage folders.
    static func assembleBundledHTML(from webUIDir: URL) throws -> String {
        var html = try String(contentsOf: webUIDir.appendingPathComponent("index.html"), encoding: .utf8)
        let css = try String(contentsOf: webUIDir.appendingPathComponent("styles.css"), encoding: .utf8)
        let seedJs = try String(contentsOf: webUIDir.appendingPathComponent("seed-corpus.js"), encoding: .utf8)
        let exportJs = try String(contentsOf: webUIDir.appendingPathComponent("export.js"), encoding: .utf8)
        let dictJs = try String(contentsOf: webUIDir.appendingPathComponent("dictionary.js"), encoding: .utf8)
        let aiAgentJs = try String(contentsOf: webUIDir.appendingPathComponent("ai-agent.js"), encoding: .utf8)
        let vaultJs = (try? String(contentsOf: webUIDir.appendingPathComponent("vault-native.js"), encoding: .utf8)) ?? ""
        let sourcesJsURL = webUIDir.appendingPathComponent("sources.js")
        let sourcesJs = (try? String(contentsOf: sourcesJsURL, encoding: .utf8)) ?? ""
        let memosJs = try String(contentsOf: webUIDir.appendingPathComponent("memos.js"), encoding: .utf8)
        let aiImportJs = try String(contentsOf: webUIDir.appendingPathComponent("ai-import.js"), encoding: .utf8)
        let appJs = try String(contentsOf: webUIDir.appendingPathComponent("app.js"), encoding: .utf8)

        let logo = try Data(contentsOf: webUIDir.appendingPathComponent("app-icon.png"))
        html = html.replacingOccurrences(
            of: "src=\"./app-icon.png\"",
            with: "src=\"data:image/png;base64,\(logo.base64EncodedString())\""
        )
        html = html.replacingOccurrences(
            of: "<link rel=\"stylesheet\" href=\"./styles.css\">",
            with: "<style>\n\(css)\n</style>"
        )
        html = html.replacingOccurrences(
            of: "<script src=\"./vault-native.js\"></script>",
            with: "<script>\n\(vaultJs)\n</script>"
        )
        html = html.replacingOccurrences(
            of: "<script src=\"./seed-corpus.js\"></script>",
            with: "<script>\n\(seedJs)\n</script>"
        )
        html = html.replacingOccurrences(
            of: "<script src=\"./export.js\"></script>",
            with: "<script>\n\(exportJs)\n</script>"
        )
        html = html.replacingOccurrences(
            of: "<script src=\"./dictionary.js\"></script>",
            with: "<script>\n\(dictJs)\n</script>"
        )
        html = html.replacingOccurrences(
            of: "<script src=\"./ai-agent.js\"></script>",
            with: "<script>\n\(aiAgentJs)\n</script>"
        )
        html = html.replacingOccurrences(
            of: "<script src=\"./sources.js\"></script>",
            with: "<script>\n\(sourcesJs)\n</script>"
        )
        html = html.replacingOccurrences(
            of: "<script src=\"./memos.js\"></script>",
            with: "<script>\n\(memosJs)\n</script>"
        )
        html = html.replacingOccurrences(
            of: "<script src=\"./ai-import.js\"></script>",
            with: "<script>\n\(aiImportJs)\n</script>"
        )
        html = html.replacingOccurrences(
            of: "<script src=\"./app.js\"></script>",
            with: "<script>\n\(appJs)\n</script>"
        )
        return html
    }

    private func loadLocalWebUI() {
        guard let webUIDir = Self.resolveWebUIDirectory(),
              let assembledHTML = try? Self.assembleBundledHTML(from: webUIDir) else {
            let fallback = """
            <!DOCTYPE html><html><body style="font-family:-apple-system;padding:40px;background:#f3efe6;color:#1d1c19;">
            <h2>Missing WebUI Resources</h2>
            <p>Could not locate <code>Resources/WebUI/</code> inside the application bundle.</p>
            </body></html>
            """
            webView.loadHTMLString(fallback, baseURL: nil)
            return
        }
        webView.loadHTMLString(assembledHTML, baseURL: URL(string: "app://workbench.local/"))
    }

    func windowWillClose(_ notification: Notification) {
        sourcePopoutController?.close()
        sourcePopoutController = nil
        editorPopout?.onClosed = nil
        editorPopout?.close()
        editorPopout = nil
        MetomService.shared.shutdown()
        ParseqCropService.shared.shutdown()
        StorageManager.shared.flushPendingWrites()
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        runJS("document.body.classList.add('is-fullscreen');")
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        runJS("document.body.classList.remove('is-fullscreen');")
    }

    // MARK: - WKNavigationDelegate (Enforce Strictly Local Offline Navigation)

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let allowedSchemes: Set<String> = ["app", "dict", "source", "file", "about", "data", "blob"]
        if let scheme = url.scheme?.lowercased(), allowedSchemes.contains(scheme) {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isPageLoaded = true
        flushPendingImportedFiles()
    }

    // MARK: - Open JSON Backup from Finder / Dock

    func importExternalJsonFile(at url: URL) {
        guard let content = try? String(contentsOf: url, encoding: .utf8) else { return }
        if isPageLoaded {
            sendImportedJsonToWeb(content)
        } else {
            pendingImportedJsonStrings.append(content)
        }
    }

    private func flushPendingImportedFiles() {
        guard isPageLoaded, !pendingImportedJsonStrings.isEmpty else { return }
        let items = pendingImportedJsonStrings
        pendingImportedJsonStrings.removeAll()
        for json in items {
            sendImportedJsonToWeb(json)
        }
    }

    func importExternalFile(at url: URL) {
        let lower = url.pathExtension.lowercased()
        if lower == "md" || lower == "markdown" {
            guard let text = try? String(contentsOf: url, encoding: .utf8) else { return }
            sendImportedMarkdownToWeb(text, filename: url.lastPathComponent)
        } else {
            importExternalJsonFile(at: url)
        }
    }

    private func sendImportedMarkdownToWeb(_ mdString: String, filename: String) {
        guard let encoded = try? JSONSerialization.data(withJSONObject: [mdString, filename]),
              let arrLiteral = String(data: encoded, encoding: .utf8) else { return }
        let js = "if (window.applyImportedMarkdownString) { const _a = (\(arrLiteral)); window.applyImportedMarkdownString(_a[0], _a[1]); }"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func sendImportedJsonToWeb(_ jsonString: String) {
        guard let encoded = try? JSONSerialization.data(withJSONObject: [jsonString]),
              let arrLiteral = String(data: encoded, encoding: .utf8) else { return }
        let js = "if (window.applyImportedJsonString) { window.applyImportedJsonString((\(arrLiteral))[0]); }"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    // MARK: - WKScriptMessageHandlerWithReply

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame else {
            replyHandler(nil, "Blocked non-main-frame bridge request")
            return
        }
        guard message.name == "workbench",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            replyHandler(nil, "Invalid message format")
            return
        }
        handleWorkbenchAction(action: action, body: body, replyHandler: replyHandler)
    }

    /// Handles one `workbench` bridge action. The separate Sentence Editor window's actions also
    /// come here (through `handleEditorPopoutAction`), except those that touch saving or the window.
    func handleWorkbenchAction(action: String, body: [String: Any], replyHandler: @escaping (Any?, String?) -> Void) {
        // Library vault (folder-backed library): safe, vault-scoped file operations
        if action.hasPrefix("vault") {
            VaultManager.shared.handle(action: action, body: body, presentingWindow: window, replyHandler: replyHandler)
            return
        }

        switch action {
        case "cwPopoutOpen":
            openEditorPopout(stateJson: body["stateJson"] as? String, focus: body["focus"] as? [String: Any])
            replyHandler(["ok": true], nil)

        case "cwPopoutFocus":
            if let focus = body["focus"] as? [String: Any] {
                editorPopoutFocus = focus
                editorPopout?.setDocTitle(focus["docTitle"] as? String)
                editorPopout?.callJS("__cwPopoutFocus", payload: focus)
            }
            replyHandler(["ok": true, "isOpen": editorPopout != nil], nil)

        case "cwPopoutRaise":
            if let win = editorPopout?.window {
                if win.isMiniaturized { win.deminiaturize(nil) }
                win.makeKeyAndOrderFront(nil)
            }
            replyHandler(["ok": true, "isOpen": editorPopout != nil], nil)

        case "cwPopoutClose":
            replyHandler(["ok": true], nil)
            DispatchQueue.main.async { [weak self] in
                self?.editorPopout?.close()
            }

        case "cwPopoutPushDoc":
            if var focus = editorPopoutFocus, (focus["docId"] as? String) == (body["docId"] as? String) {
                focus["docJson"] = body["docJson"]
                focus["kunJson"] = body["kunJson"]
                editorPopoutFocus = focus
            }
            editorPopout?.callJS("__cwPopoutReceiveDoc", payload: body)
            replyHandler(["ok": true], nil)

        case "loadBootData":
            let payload = StorageManager.shared.loadBootPayload()
            replyHandler(payload, nil)

        case "backupCorruptState":
            let backupName = StorageManager.shared.backupCorruptStateFile() ?? ""
            replyHandler(["backupName": backupName], nil)

        case "createPreImportBackup":
            let backupName = StorageManager.shared.writePreImportSnapshot() ?? ""
            replyHandler(["backupName": backupName], nil)

        case "saveState":
            guard let json = body["json"] as? String else {
                replyHandler(nil, "Missing state JSON")
                return
            }
            StorageManager.shared.saveStateJson(json) { err in
                DispatchQueue.main.async {
                    if let err = err {
                        replyHandler(nil, err.localizedDescription)
                    } else {
                        replyHandler(["ok": true], nil)
                    }
                }
            }



        case "savePrefs":
            guard let json = body["json"] as? String else {
                replyHandler(nil, "Missing prefs JSON")
                return
            }
            StorageManager.shared.savePreferencesJson(json) { err in
                DispatchQueue.main.async {
                    if let err = err {
                        replyHandler(nil, err.localizedDescription)
                    } else {
                        replyHandler(["ok": true], nil)
                    }
                }
            }

        case "setAppearance":
            AppAppearance.apply(body["mode"] as? String)
            replyHandler(["ok": true], nil)

        case "updateWindowSubtitle":
            let subtitle = (body["subtitle"] as? String) ?? ""
            window?.title = subtitle.isEmpty ? "Classical Japanese Workbench" : "Classical Japanese Workbench — \(subtitle)"
            replyHandler(["ok": true], nil)

        case "startWindowDrag":
            if let win = window {
                if let cur = NSApp.currentEvent, cur.type == .leftMouseDown || cur.type == .leftMouseDragged {
                    win.performDrag(with: cur)
                } else if let synth = NSEvent.mouseEvent(
                    with: .leftMouseDown,
                    location: win.mouseLocationOutsideOfEventStream,
                    modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: win.windowNumber,
                    context: nil,
                    eventNumber: 0,
                    clickCount: 1,
                    pressure: 1.0
                ) {
                    win.performDrag(with: synth)
                }
            }
            replyHandler(["ok": true], nil)

        case "zoomWindow":
            window?.zoom(nil)
            replyHandler(["ok": true], nil)

        case "exportFile":
            handleExportFile(body: body, replyHandler: replyHandler)

        case "importJsonFile":
            handleImportJsonPanel(replyHandler: replyHandler)

        case "importMarkdownFile":
            handleImportMarkdownPanel(replyHandler: replyHandler)

        case "revealDataFolder":
            revealLocalDataFolder()
            replyHandler(["ok": true], nil)

        case "dictList":
            dictQueue.async {
                let payload = DictionaryManager.shared.getDictionaryListPayload()
                DispatchQueue.main.async { replyHandler(payload, nil) }
            }

        case "dictLookup":
            let query = (body["query"] as? String) ?? ""
            let dictId = body["dictId"] as? String
            dictQueue.async {
                let payload = DictionaryManager.shared.lookup(query: query, onlyDictId: dictId)
                DispatchQueue.main.async { replyHandler(payload, nil) }
            }

        case "dictSuggest":
            let prefix = (body["prefix"] as? String) ?? ""
            let limit = (body["limit"] as? Int) ?? 18
            dictQueue.async {
                let sugs = DictionaryManager.shared.suggest(prefix: prefix, limit: limit)
                DispatchQueue.main.async { replyHandler(["suggestions": sugs], nil) }
            }

        case "dictAddFolder":
            handleAddDictionaryFolder(replyHandler: replyHandler)

        case "dictRemoveFolder":
            let path = (body["path"] as? String) ?? ""
            dictQueue.async {
                DictionaryManager.shared.removeFolderPath(path)
                let payload = DictionaryManager.shared.getDictionaryListPayload()
                DispatchQueue.main.async { replyHandler(payload, nil) }
            }

        case "dictToggleEnabled":
            let id = (body["id"] as? String) ?? ""
            let enabled = (body["enabled"] as? Bool) ?? true
            dictQueue.async {
                DictionaryManager.shared.setDictionaryEnabled(id: id, enabled: enabled)
                let payload = DictionaryManager.shared.getDictionaryListPayload()
                DispatchQueue.main.async { replyHandler(payload, nil) }
            }

        case "dictMove":
            let id = (body["id"] as? String) ?? ""
            let direction = (body["direction"] as? Int) ?? 0
            dictQueue.async {
                DictionaryManager.shared.moveDictionary(id: id, direction: direction)
                let payload = DictionaryManager.shared.getDictionaryListPayload()
                DispatchQueue.main.async { replyHandler(payload, nil) }
            }

        case "openExternalLink":
            // A link in a memo: opens in the default browser or mail app
            if let raw = body["url"] as? String, let url = URL(string: raw),
               let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) {
                NSWorkspace.shared.open(url)
            }
            replyHandler(["ok": true], nil)

        case "dictReorder":
            let ids = (body["ids"] as? [String]) ?? []
            dictQueue.async {
                DictionaryManager.shared.reorderDictionaries(ids: ids)
                let payload = DictionaryManager.shared.getDictionaryListPayload()
                DispatchQueue.main.async { replyHandler(payload, nil) }
            }

        case "dictReload":
            dictQueue.async {
                DictionaryManager.shared.reloadAllDictionaries()
                let payload = DictionaryManager.shared.getDictionaryListPayload()
                DispatchQueue.main.async { replyHandler(payload, nil) }
            }

        case "aiGetConfig":
            DispatchQueue.global(qos: .userInitiated).async {
                let payload = AIService.shared.getConfigPayload()
                DispatchQueue.main.async { replyHandler(payload, nil) }
            }

        case "aiSaveKey":
            let provider = (body["provider"] as? String) ?? ""
            let key = (body["key"] as? String) ?? ""
            guard !provider.isEmpty else {
                replyHandler(nil, "Missing provider ID")
                return
            }
            _ = KeychainManager.shared.saveKey(key, for: provider)
            AIService.shared.updatePreferences(
                activeProvider: nil,
                providerModel: (body["model"] as? String).map { (provider, $0) },
                customBaseURL: body["customBaseURL"] as? String,
                antigravityPath: (body["antigravityPath"] as? String) ?? Self.cliPathArgument(body, for: "antigravity"),
                claudeCodePath: Self.cliPathArgument(body, for: "claude_code")
            )
            replyHandler(AIService.shared.getConfigPayload(), nil)

        case "aiDeleteKey":
            let provider = (body["provider"] as? String) ?? ""
            if !provider.isEmpty {
                KeychainManager.shared.deleteKey(for: provider)
            }
            replyHandler(AIService.shared.getConfigPayload(), nil)

        case "aiUpdatePrefs":
            let activeProv = body["activeProvider"] as? String
            var provModel: (String, String)? = nil
            if let pid = body["provider"] as? String, let m = body["model"] as? String {
                provModel = (pid, m)
            }
            let customURL = body["customBaseURL"] as? String
            let agyPath = (body["antigravityPath"] as? String) ?? Self.cliPathArgument(body, for: "antigravity")
            AIService.shared.updatePreferences(
                activeProvider: activeProv,
                providerModel: provModel,
                customBaseURL: customURL,
                antigravityPath: agyPath,
                claudeCodePath: Self.cliPathArgument(body, for: "claude_code")
            )
            replyHandler(AIService.shared.getConfigPayload(), nil)

        case "aiFetchModels":
            let provider = body["provider"] as? String
            Task {
                do {
                    let models = try await AIService.shared.fetchRemoteModels(providerId: provider)
                    await MainActor.run { replyHandler(["models": models], nil) }
                } catch {
                    await MainActor.run { replyHandler(nil, error.localizedDescription) }
                }
            }

        case "aiCancel":
            for (_, t) in activeAITasks { t.cancel() }
            activeAITasks.removeAll()
            AIService.shared.cancelAllActiveRequests()
            KotenOCRService.shared.cancelCurrent()
            replyHandler(["ok": true], nil)

        case "aiChat":
            let provider = body["provider"] as? String
            let model = body["model"] as? String
            let systemPrompt = (body["systemPrompt"] as? String) ?? ""
            let rawMsgs = (body["messages"] as? [[String: Any]]) ?? []
            let parsedMsgs: [AIService.ChatMessage] = rawMsgs.map { rm in
                let role = (rm["role"] as? String) ?? "user"
                let text = (rm["text"] as? String) ?? ""
                let rawImgs = (rm["images"] as? [[String: Any]]) ?? []
                let imgs: [AIService.ChatImage] = rawImgs.compactMap { ri in
                    guard let b64 = ri["base64Data"] as? String, !b64.isEmpty else { return nil }
                    let mime = (ri["mimeType"] as? String) ?? "image/png"
                    return AIService.ChatImage(mimeType: mime, base64Data: b64)
                }
                return AIService.ChatMessage(role: role, text: text, images: imgs)
            }
            let reqId = UUID()
            let task = Task { [weak self] in
                defer {
                    Task { @MainActor in self?.activeAITasks.removeValue(forKey: reqId) }
                }
                do {
                    let result = try await AIService.shared.sendChat(
                        providerId: provider,
                        modelOverride: model,
                        systemPrompt: systemPrompt,
                        messages: parsedMsgs
                    )
                    await MainActor.run {
                        replyHandler([
                            "reply": result.reply,
                            "providerName": result.providerName,
                            "modelUsed": result.modelUsed,
                            "truncated": result.truncated,
                            "finishReason": result.finishReason
                        ], nil)
                    }
                } catch is CancellationError {
                    await MainActor.run { replyHandler(nil, "Stopped by user.") }
                } catch {
                    let nsErr = error as NSError
                    let msg = (nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled)
                        ? "Stopped by user."
                        : error.localizedDescription
                    await MainActor.run { replyHandler(nil, msg) }
                }
            }
            activeAITasks[reqId] = task

        case "pdfSelectFile":
            handleSelectPDFPanel(replyHandler: replyHandler)

        case "pdfExtractPages":
            let path = (body["path"] as? String) ?? ""
            let startPage = (body["startPage"] as? Int) ?? 1
            let endPage = (body["endPage"] as? Int) ?? 1
            let renderImages = (body["renderImages"] as? Bool) ?? true
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    let pages = try PDFExtractor.extractPages(
                        at: URL(fileURLWithPath: path),
                        startPage: startPage,
                        endPage: endPage,
                        renderImages: renderImages
                    )
                    let serialized: [[String: Any]] = pages.map { p in
                        [
                            "pageNumber": p.pageNumber,
                            "embeddedText": p.embeddedText,
                            "pngBase64": p.pngBase64,
                            "widthPx": p.widthPx,
                            "heightPx": p.heightPx
                        ]
                    }
                    DispatchQueue.main.async { replyHandler(["pages": serialized], nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }

        case "kotenOcrStatus":
            replyHandler(KotenOCRService.shared.status(), nil)

        case "kotenOcrSelectImages":
            let panel = NSOpenPanel()
            panel.title = "Choose Classical Manuscript / Woodblock Images for NDL古典籍OCR-Lite"
            panel.canChooseFiles = true
            panel.canChooseDirectories = false
            panel.allowsMultipleSelection = true
            panel.allowedContentTypes = [.png, .jpeg, .tiff, .bmp, .webP]
            let finishOpen: (NSApplication.ModalResponse) -> Void = { response in
                guard response == .OK, !panel.urls.isEmpty else {
                    replyHandler(["selected": false], nil)
                    return
                }
                let sorted = panel.urls.sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
                let files: [[String: Any]] = sorted.enumerated().map { idx, u in
                    ["pageNumber": idx + 1, "path": u.path, "filename": u.lastPathComponent]
                }
                let title = sorted.count == 1
                    ? sorted[0].deletingPathExtension().lastPathComponent
                    : "\(sorted[0].deletingPathExtension().lastPathComponent) (+\(sorted.count - 1) images)"
                replyHandler([
                    "selected": true,
                    "isImages": true,
                    "path": sorted[0].path,
                    "filename": sorted.count == 1 ? sorted[0].lastPathComponent : "\(sorted.count) images (\(sorted[0].lastPathComponent)…)",
                    "title": title,
                    "pageCount": sorted.count,
                    "files": files
                ], nil)
            }
            if let win = window, win.isVisible {
                panel.beginSheetModal(for: win, completionHandler: finishOpen)
            } else {
                finishOpen(panel.runModal())
            }

        case "kotenOcrRunPage":
            let pdfPath = body["pdfPath"] as? String
            let pageNumber = body["pageNumber"] as? Int
            let imagePath = body["imagePath"] as? String
            let imageBase64 = body["imageBase64"] as? String
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    let result = try KotenOCRService.shared.runOCR(
                        pdfPath: pdfPath,
                        pageNumber: pageNumber,
                        imagePath: imagePath,
                        imageBase64: imageBase64
                    )
                    DispatchQueue.main.async { replyHandler(result, nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }

        case "sourceGetLibraryInfo":
            replyHandler(SourceLibraryManager.shared.getLibraryInfoPayload(), nil)

        case "sourceChooseRootFolder":
            handleChooseSourceLibraryRoot(replyHandler: replyHandler)

        case "sourceResetRootFolder":
            replyHandler(SourceLibraryManager.shared.setCustomRootDirectory(nil), nil)

        case "sourceAttachFiles":
            handleSourceAttachFiles(body: body, replyHandler: replyHandler)

        case "sourceAttachPDF":
            handleSourceAttachPDF(body: body, replyHandler: replyHandler)

        case "sourceAttachImages":
            handleSourceAttachImages(body: body, replyHandler: replyHandler)

        case "sourceScanDocFolder":
            let docFolder = (body["docFolder"] as? String) ?? ""
            let docTitle = (body["docTitle"] as? String) ?? "Untitled Text"
            let existing = (body["witnesses"] as? [[String: Any]]) ?? []
            sourceQueue.async {
                let synced = SourceLibraryManager.shared.scanDocFinderFolder(
                    docFolder: docFolder,
                    docTitle: docTitle,
                    existingWitnesses: existing
                )
                DispatchQueue.main.async { replyHandler(["witnesses": synced], nil) }
            }

        case "sourceRelocateDoc":
            let newFolder = (body["docFolder"] as? String) ?? ""
            let newTitle = (body["docTitle"] as? String) ?? "Untitled Text"
            let witnesses = (body["witnesses"] as? [[String: Any]]) ?? []
            sourceQueue.async {
                let relocated = SourceLibraryManager.shared.relocateWitnessesForDoc(
                    newDocFolder: newFolder,
                    newDocTitle: newTitle,
                    witnesses: witnesses
                )
                DispatchQueue.main.async { replyHandler(["witnesses": relocated], nil) }
            }

        case "sourceDeleteWitnessFile":
            let relPath = (body["relPath"] as? String) ?? ""
            sourceQueue.async {
                if !relPath.isEmpty {
                    SourceLibraryManager.shared.removeWitnessFromDiskIfRequested(relPath: relPath)
                }
                DispatchQueue.main.async { replyHandler(["ok": true], nil) }
            }

        case "sourceRevealInFinder":
            let relPath = body["relPath"] as? String
            let pageIndex = body["page"] as? Int
            let files = body["files"] as? [String]
            let docFolder = body["docFolder"] as? String
            let docTitle = body["docTitle"] as? String
            let ok = SourceLibraryManager.shared.revealInFinder(
                relPath: relPath,
                pageIndex: pageIndex,
                files: files,
                docFolder: docFolder,
                docTitle: docTitle
            )
            replyHandler(["ok": ok], nil)

        case "sourceOcrWitnessPage":
            let relPath = (body["relPath"] as? String) ?? ""
            let kind = (body["kind"] as? String) ?? "pdf"
            let pageNumber = max(1, (body["page"] as? Int) ?? 1)
            let files = body["files"] as? [String]
            DispatchQueue.global(qos: .userInitiated).async {
                let resolved = SourceLibraryManager.shared.resolveWitnessPageSource(
                    relPath: relPath,
                    kind: kind,
                    pageNumber: pageNumber,
                    files: files
                )
                do {
                    let result = try KotenOCRService.shared.runOCR(
                        pdfPath: resolved.pdfPath,
                        pageNumber: resolved.pageNumber,
                        imagePath: resolved.imagePath,
                        imageBase64: nil
                    )
                    DispatchQueue.main.async { replyHandler(result, nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }

        case "sourceOpenPopout":
            openOrSyncSourcePopout(payload: body, bringToFront: true)
            replyHandler(["ok": true], nil)

        case "sourceSyncPopout":
            if sourcePopoutController != nil {
                openOrSyncSourcePopout(payload: body, bringToFront: false)
            }
            replyHandler(["ok": true, "isOpen": sourcePopoutController != nil], nil)

        case "sourceClosePopout":
            sourcePopoutController?.close()
            sourcePopoutController = nil
            replyHandler(["ok": true], nil)

        case "metomStatus":
            var st = MetomService.shared.status()
            st["parseq"] = ParseqCropService.shared.status()
            replyHandler(st, nil)

        case "metomInstall":
            MetomService.shared.installModel { res, err in
                replyHandler(res, err)
            }

        case "metomInspectCrop":
            let relPath = (body["relPath"] as? String) ?? ""
            let kind = (body["kind"] as? String) ?? "pdf"
            let page = max(1, (body["page"] as? Int) ?? 1)
            let files = body["files"] as? [String]
            let rot = (body["rotation"] as? Int) ?? 0
            let topK = (body["topK"] as? Int) ?? 8
            let orientation = (body["orientation"] as? String) ?? "auto"
            let defaultEngine = ParseqCropService.shared.isModelAvailable("v3") ? "v3" : "ndl_base"
            let engine = (body["engine"] as? String) ?? defaultEngine
            let cropDict = (body["crop"] as? [String: Any]) ?? [:]
            let nx = CGFloat((cropDict["x"] as? Double) ?? Double((cropDict["x"] as? NSNumber)?.doubleValue ?? 0))
            let ny = CGFloat((cropDict["y"] as? Double) ?? Double((cropDict["y"] as? NSNumber)?.doubleValue ?? 0))
            let nw = CGFloat((cropDict["w"] as? Double) ?? Double((cropDict["w"] as? NSNumber)?.doubleValue ?? 0))
            let nh = CGFloat((cropDict["h"] as? Double) ?? Double((cropDict["h"] as? NSNumber)?.doubleValue ?? 0))
            let normCrop = MetomService.NormalizedCrop(x: nx, y: ny, w: nw, h: nh)
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    let res = try MetomService.shared.inspectCrop(
                        relPath: relPath,
                        kind: kind,
                        pageNumber: page,
                        files: files,
                        crop: normCrop,
                        rotationDegrees: rot,
                        topK: topK,
                        orientation: orientation,
                        engine: engine
                    )
                    DispatchQueue.main.async { replyHandler(res, nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }

        case "parseqSaveCorrection":
            let cropDataUrl = (body["cropDataUrl"] as? String) ?? ""
            let correctedText = (body["correctedText"] as? String) ?? ""
            let parseqPred = (body["parseqPred"] as? String) ?? ""
            let metomTop = (body["metomTop"] as? String) ?? ""
            let docTitle = (body["docTitle"] as? String) ?? ""
            let witnessTitle = (body["witnessTitle"] as? String) ?? ""
            let page = (body["page"] as? Int) ?? 1
            let orientation = (body["orientation"] as? String) ?? "vertical"
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    let res = try ParseqCropService.shared.saveCorrection(
                        cropDataUrl: cropDataUrl,
                        correctedText: correctedText,
                        parseqPred: parseqPred,
                        metomTop: metomTop,
                        docTitle: docTitle,
                        witnessTitle: witnessTitle,
                        page: page,
                        orientation: orientation
                    )
                    DispatchQueue.main.async { replyHandler(res, nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }

        case "parseqRevealCorrections":
            let ok = ParseqCropService.shared.revealCorrectionsFolderInFinder()
            replyHandler(["ok": ok], nil)

        case "kotenAppLaunch":
            let ok = ParseqCropService.shared.launchKotenCropOCRApp()
            replyHandler(["ok": ok], nil)

        default:
            replyHandler(nil, "Unknown action: \(action)")
        }
    }

    private func handleSelectPDFPanel(replyHandler: @escaping (Any?, String?) -> Void) {
        let panel = NSOpenPanel()
        panel.title = "Choose PDF to Extract Classical Japanese Text"
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = [.pdf]

        let finishOpen: (NSApplication.ModalResponse) -> Void = { response in
            guard response == .OK, let url = panel.url else {
                replyHandler(["selected": false], nil)
                return
            }
            do {
                var info = try PDFExtractor.inspectPDF(at: url)
                info["selected"] = true
                replyHandler(info, nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }

        if let win = window, win.isVisible {
            panel.beginSheetModal(for: win, completionHandler: finishOpen)
        } else {
            finishOpen(panel.runModal())
        }
    }

    private func handleAddDictionaryFolder(replyHandler: @escaping (Any?, String?) -> Void) {
        let panel = NSOpenPanel()
        panel.title = "Choose Folder Containing MDict (.mdx / .mdd) Dictionaries"
        panel.message = "Files are read-only and will never be modified."
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false

        let finishOpen: (NSApplication.ModalResponse) -> Void = { [weak self] response in
            guard response == .OK, let url = panel.url else {
                replyHandler(["added": false], nil)
                return
            }
            self?.dictQueue.async {
                DictionaryManager.shared.addFolderPath(url.path)
                var payload = DictionaryManager.shared.getDictionaryListPayload()
                payload["added"] = true
                DispatchQueue.main.async { replyHandler(payload, nil) }
            }
        }

        if let win = window, win.isVisible {
            panel.beginSheetModal(for: win, completionHandler: finishOpen)
        } else {
            finishOpen(panel.runModal())
        }
    }

    private func handleExportFile(body: [String: Any], replyHandler: @escaping (Any?, String?) -> Void) {
        let suggestedName = (body["suggestedName"] as? String) ?? "export.txt"
        let fileType = (body["fileType"] as? String) ?? "txt"
        let encoding = (body["encoding"] as? String) ?? "utf8"
        let payload = (body["data"] as? String) ?? ""

        let dataToWrite: Data?
        if encoding == "base64" {
            dataToWrite = Data(base64Encoded: payload, options: .ignoreUnknownCharacters)
        } else {
            dataToWrite = payload.data(using: .utf8)
        }

        guard let finalData = dataToWrite else {
            replyHandler(nil, "Failed to encode export file data")
            return
        }

        let panel = NSSavePanel()
        panel.canCreateDirectories = true
        panel.isExtensionHidden = false
        panel.nameFieldStringValue = suggestedName

        switch fileType {
        case "docx":
            panel.title = "Export Word Document (.docx)"
            if let docxType = UTType("org.openxmlformats.wordprocessingml.document") ?? UTType(filenameExtension: "docx") {
                panel.allowedContentTypes = [docxType]
            }
        case "md":
            panel.title = "Export Markdown (.md)"
            if let mdType = UTType(filenameExtension: "md") {
                panel.allowedContentTypes = [mdType, .plainText]
            }
        case "json":
            panel.title = "Save Workbench Backup (.json)"
            panel.allowedContentTypes = [.json]
        default:
            panel.title = "Export File"
        }

        let finishSave: (NSApplication.ModalResponse) -> Void = { response in
            guard response == .OK, let targetURL = panel.url else {
                replyHandler(["saved": false], nil)
                return
            }
            do {
                try finalData.write(to: targetURL, options: .atomic)
                replyHandler(["saved": true, "path": targetURL.path], nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }

        if let win = window, win.isVisible {
            panel.beginSheetModal(for: win, completionHandler: finishSave)
        } else {
            finishSave(panel.runModal())
        }
    }

    private func handleImportJsonPanel(replyHandler: @escaping (Any?, String?) -> Void) {
        let panel = NSOpenPanel()
        panel.title = "Import Workbench Backup (.json) or Shared Document (.md)"
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        var types: [UTType] = [.json]
        if let mdType = UTType(filenameExtension: "md") { types.append(mdType) }
        if let mdownType = UTType(filenameExtension: "markdown") { types.append(mdownType) }
        panel.allowedContentTypes = types

        let finishOpen: (NSApplication.ModalResponse) -> Void = { response in
            guard response == .OK, let url = panel.url else {
                replyHandler(["loaded": false], nil)
                return
            }
            do {
                let text = try String(contentsOf: url, encoding: .utf8)
                replyHandler([
                    "loaded": true,
                    "filename": url.lastPathComponent,
                    "content": text
                ], nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }

        if let win = window, win.isVisible {
            panel.beginSheetModal(for: win, completionHandler: finishOpen)
        } else {
            finishOpen(panel.runModal())
        }
    }

    private func handleImportMarkdownPanel(replyHandler: @escaping (Any?, String?) -> Void) {
        let panel = NSOpenPanel()
        panel.title = "Import Shared Document (.md)"
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        var types: [UTType] = []
        if let mdType = UTType(filenameExtension: "md") { types.append(mdType) }
        if let mdownType = UTType(filenameExtension: "markdown") { types.append(mdownType) }
        types.append(.plainText)
        panel.allowedContentTypes = types

        let finishOpen: (NSApplication.ModalResponse) -> Void = { response in
            guard response == .OK, let url = panel.url else {
                replyHandler(["loaded": false], nil)
                return
            }
            do {
                let text = try String(contentsOf: url, encoding: .utf8)
                replyHandler([
                    "loaded": true,
                    "filename": url.lastPathComponent,
                    "content": text
                ], nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }

        if let win = window, win.isVisible {
            panel.beginSheetModal(for: win, completionHandler: finishOpen)
        } else {
            finishOpen(panel.runModal())
        }
    }

    func revealLocalDataFolder() {
        let dirURL = StorageManager.shared.baseDirectoryURL
        let stateURL = StorageManager.shared.stateFileURL
        if FileManager.default.fileExists(atPath: stateURL.path) {
            NSWorkspace.shared.activateFileViewerSelecting([stateURL])
        } else {
            NSWorkspace.shared.open(dirURL)
        }
    }

    // MARK: - WKUIDelegate (Native macOS NSAlert Sheets for JS alert/confirm/prompt)

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "Classical Japanese Workbench"
        alert.informativeText = message
        alert.alertStyle = .informational
        alert.addButton(withTitle: "OK")

        if let win = window, win.isVisible {
            alert.beginSheetModal(for: win) { _ in completionHandler() }
        } else {
            alert.runModal()
            completionHandler()
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "Confirm Action"
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.addButton(withTitle: "Confirm")
        alert.addButton(withTitle: "Cancel")

        if let win = window, win.isVisible {
            alert.beginSheetModal(for: win) { resp in
                completionHandler(resp == .alertFirstButtonReturn)
            }
        } else {
            let resp = alert.runModal()
            completionHandler(resp == .alertFirstButtonReturn)
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = prompt
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")

        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        input.stringValue = defaultText ?? ""
        alert.accessoryView = input

        if let win = window, win.isVisible {
            alert.beginSheetModal(for: win) { resp in
                completionHandler(resp == .alertFirstButtonReturn ? input.stringValue : nil)
            }
        } else {
            let resp = alert.runModal()
            completionHandler(resp == .alertFirstButtonReturn ? input.stringValue : nil)
        }
    }

    // MARK: - Native Menu Bar Actions -> Workbench JS Commands

    /// Saves everything (including a pending vault write) before the app quits for an update
    func flushWebStateForUpdate(completion: @escaping () -> Void) {
        guard isPageLoaded else { completion(); return }
        let js = """
        try { if (typeof flushLocalStateSaveNow === "function") flushLocalStateSaveNow(); } catch (e) {}
        try { if (window.CJWVault && window.CJWVault.isActive()) { await window.CJWVault.flushNow(); } } catch (e) {}
        return true;
        """
        webView.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { _ in
            completion()
        }
    }

    // MARK: - Sentence Editor in its own window

    private func openEditorPopout(stateJson: String?, focus: [String: Any]?) {
        editorPopoutStateJSON = stateJson
        editorPopoutFocus = focus
        if let pop = editorPopout {
            pop.setDocTitle(focus?["docTitle"] as? String)
            if let focus = focus { pop.callJS("__cwPopoutFocus", payload: focus) }
            pop.showWindow(self)
            pop.window?.makeKeyAndOrderFront(self)
            return
        }
        guard let webUIDir = Self.resolveWebUIDirectory(),
              let html = try? Self.assembleBundledHTML(from: webUIDir) else { return }
        let pop = EditorPopoutWindowController(html: html, nextTo: window)
        pop.setDocTitle(focus?["docTitle"] as? String)
        pop.onAction = { [weak self] action, body, reply in
            guard let self = self else { reply(nil, "Main window closed"); return }
            self.handleEditorPopoutAction(action: action, body: body, replyHandler: reply)
        }
        pop.onClosed = { [weak self] in
            guard let self = self else { return }
            self.editorPopout = nil
            self.editorPopoutStateJSON = nil
            self.runJS("if (window.__cwPopoutClosed) window.__cwPopoutClosed();")
        }
        editorPopout = pop
        pop.showWindow(self)
        pop.window?.makeKeyAndOrderFront(self)
    }

    private func callMainJS(_ fn: String, payload: Any) {
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        runJS("if (window.\(fn)) window.\(fn)(\(json));")
    }

    /// Bridge actions from the editor window. It never saves or touches the vault itself:
    /// edits are handed to the main window, which saves them.
    func handleEditorPopoutAction(action: String, body: [String: Any], replyHandler: @escaping (Any?, String?) -> Void) {
        switch action {
        case "loadBootData":
            var payload = StorageManager.shared.loadBootPayload()
            if let s = editorPopoutStateJSON, !s.isEmpty {
                payload["stateJson"] = s
                payload["stateFileExists"] = true
            }
            replyHandler(payload, nil)

        case "cwPopoutReady":
            replyHandler(["focus": editorPopoutFocus ?? [String: Any]()], nil)

        case "cwPopoutDocChanged":
            callMainJS("__cwApplyFromPopout", payload: [
                "docId": body["docId"] ?? "",
                "docJson": body["docJson"] ?? "",
                "kunJson": body["kunJson"] ?? ""
            ] as [String: Any])
            if var focus = editorPopoutFocus, (focus["docId"] as? String) == (body["docId"] as? String) {
                focus["docJson"] = body["docJson"]
                focus["kunJson"] = body["kunJson"]
                editorPopoutFocus = focus
            }
            replyHandler(["ok": true], nil)

        case "cwPopoutFocusChanged":
            if var focus = editorPopoutFocus {
                focus["paraId"] = body["paraId"]
                focus["idx"] = body["idx"]
                editorPopoutFocus = focus
            }
            editorPopout?.setDocTitle(body["docTitle"] as? String)
            callMainJS("__cwPopoutFocusChanged", payload: [
                "docId": body["docId"] ?? "",
                "paraId": body["paraId"] ?? "",
                "idx": body["idx"] ?? 0
            ] as [String: Any])
            replyHandler(["ok": true], nil)

        case "cwPopoutDock":
            // Back into the main window, docked below or left of the text
            let mode = (body["mode"] as? String) == "left" ? "left" : "bottom"
            callMainJS("__cwPopoutDockTo", payload: [mode] as [Any])
            replyHandler(["ok": true], nil)
            DispatchQueue.main.async { [weak self] in
                self?.editorPopout?.close()
                self?.window?.makeKeyAndOrderFront(nil)
            }

        case "savePrefs":
            if let json = body["json"] as? String {
                callMainJS("__cwApplyPrefsFromPopout", payload: [json] as [Any])
            }
            replyHandler(["ok": true], nil)

        case "saveState", "updateWindowSubtitle", "startWindowDrag", "zoomWindow",
             "backupCorruptState", "createPreImportBackup":
            replyHandler(["ok": true], nil)

        default:
            if action.hasPrefix("vault") {
                replyHandler(["active": false, "path": "", "name": "", "exists": false, "pending": ""], nil)
                return
            }
            if action.hasPrefix("cwPopout") {
                replyHandler(nil, "Not available in the editor window")
                return
            }
            handleWorkbenchAction(action: action, body: body, replyHandler: replyHandler)
        }
    }

    private func runJS(_ script: String) {
        guard isPageLoaded else { return }
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    @objc func menuDictLookupSelection(_ sender: Any?) {
        runJS("if (window.quickLookupActiveSelection) window.quickLookupActiveSelection();")
    }

    @objc func menuToggleDictionaryPanel(_ sender: Any?) {
        runJS("if (window.toggleDictionaryPanel) window.toggleDictionaryPanel();")
    }

    @objc func menuNewText(_ sender: Any?) {
        runJS("if (window.openNewDocModal) openNewDocModal('');")
    }

    @objc func menuNewFolder(_ sender: Any?) {
        runJS("if (window.openFolderModal) openFolderModal('create', '');")
    }

    @objc func menuFeedRawText(_ sender: Any?) {
        runJS("if (window.openRawTextModal) openRawTextModal();")
    }

    @objc func menuEditTextInfo(_ sender: Any?) {
        // ⌘I is italic while writing a memo
        runJS("if (!(window.memoHandlesCommand && memoHandlesCommand('italic')) && window.openEditDocInfoModal) openEditDocInfoModal();")
    }

    @objc func menuImportBackup(_ sender: Any?) {
        runJS("if (window.triggerImportJson) triggerImportJson();")
    }

    @objc func menuSaveBackup(_ sender: Any?) {
        runJS("if (window.exportJsonBackup) exportJsonBackup();")
    }

    @objc func menuExportWord(_ sender: Any?) {
        runJS("if (window.exportWordDocx) exportWordDocx();")
    }

    @objc func menuExportMarkdown(_ sender: Any?) {
        runJS("if (window.exportMarkdown) exportMarkdown();")
    }

    @objc func menuRevealDataFolder(_ sender: Any?) {
        revealLocalDataFolder()
    }

    @objc func menuUndo(_ sender: Any?) {
        runJS("if (window.__nativeMenuUndo) window.__nativeMenuUndo();")
    }

    @objc func menuRedo(_ sender: Any?) {
        runJS("if (window.__nativeMenuRedo) window.__nativeMenuRedo();")
    }

    @objc func menuViewPrimary(_ sender: Any?) {
        runJS("if (window.setStageView) setStageView('primary');")
    }

    @objc func menuViewKakikudashi(_ sender: Any?) {
        runJS("if (window.setStageView) setStageView('kakikudashi');")
    }

    @objc func menuToggleKakikudashiLayer(_ sender: Any?) {
        runJS("if (window.toggleDocKakikudashiLayer) toggleDocKakikudashiLayer();")
    }

    @objc func menuToggleEnglishPane(_ sender: Any?) {
        runJS("if (window.toggleEnglishProductPane) toggleEnglishProductPane();")
    }

    @objc func menuToggleSidebar(_ sender: Any?) {
        runJS("if (window.toggleSidebar) toggleSidebar();")
    }

    @objc func menuToggleNotesRail(_ sender: Any?) {
        runJS("if (window.toggleNotesRail) toggleNotesRail();")
    }



    @objc func menuImportPDF(_ sender: Any?) {
        runJS("if (window.openPdfExtractModal) window.openPdfExtractModal();")
    }

    @objc func menuImportWithOwnAI(_ sender: Any?) {
        runJS("if (window.openAiImportModal) window.openAiImportModal();")
    }

    @objc func menuToggleSourceViewer(_ sender: Any?) {
        runJS("if (window.toggleSourceViewerPane) window.toggleSourceViewerPane();")
    }

    @objc func menuManageSources(_ sender: Any?) {
        runJS("if (window.openManageSourcesModal) window.openManageSourcesModal();")
    }

    @objc func menuRevealSourcesFolder(_ sender: Any?) {
        _ = SourceLibraryManager.shared.revealInFinder(relPath: nil, pageIndex: nil, files: nil, docFolder: nil, docTitle: nil)
    }

    @objc func menuToggleAIAgent(_ sender: Any?) {
        runJS("if (window.toggleAiAgentPanel) window.toggleAiAgentPanel();")
    }

    @objc func menuOpenSettings(_ sender: Any?) {
        runJS("if (window.openSettingsModal) window.openSettingsModal();")
    }

    @objc func menuZoomIn(_ sender: Any?) {
        runJS("if (window.adjustFontSize) adjustFontSize(1.5);")
    }

    @objc func menuZoomOut(_ sender: Any?) {
        runJS("if (window.adjustFontSize) adjustFontSize(-1.5);")
    }

    @objc func menuResetZoom(_ sender: Any?) {
        runJS("if (window.resetAllFontSizes) resetAllFontSizes();")
    }

    // MARK: - Source Library Helpers & Pop-Out Window Coordination

    private func handleChooseSourceLibraryRoot(replyHandler: @escaping (Any?, String?) -> Void) {
        let panel = NSOpenPanel()
        panel.title = "Choose Folder for Finder-Organized Library Sources (PDFs & Scans)"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.directoryURL = SourceLibraryManager.shared.rootDirectoryURL

        let finishOpen: (NSApplication.ModalResponse) -> Void = { response in
            guard response == .OK, let url = panel.url else {
                replyHandler(["changed": false], nil)
                return
            }
            var info = SourceLibraryManager.shared.setCustomRootDirectory(url.path)
            info["changed"] = true
            replyHandler(info, nil)
        }
        if let win = window, win.isVisible {
            panel.beginSheetModal(for: win, completionHandler: finishOpen)
        } else {
            finishOpen(panel.runModal())
        }
    }

    private func handleSourceAttachFiles(body: [String: Any], replyHandler: @escaping (Any?, String?) -> Void) {
        let docFolder = (body["docFolder"] as? String) ?? ""
        let docTitle = (body["docTitle"] as? String) ?? "Untitled Text"
        let preferredTitle = body["witnessTitle"] as? String

        let panel = NSOpenPanel()
        panel.title = "Attach Files to \"\(docTitle)\""
        panel.message = "Select PDF or image files (PDF, PNG, JPEG, TIFF, WebP, HEIC, GIF, BMP), or an image folder."
        panel.canChooseFiles = true
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        var allowedTypes: [UTType] = [.pdf, .png, .jpeg, .tiff, .webP, .gif, .bmp, .folder]
        if let heic = UTType(filenameExtension: "heic") {
            allowedTypes.append(heic)
        }
        panel.allowedContentTypes = allowedTypes

        let finishOpen: (NSApplication.ModalResponse) -> Void = { [weak self] response in
            guard response == .OK, !panel.urls.isEmpty else {
                replyHandler(["attached": false, "witnesses": []], nil)
                return
            }
            let chosen = panel.urls
            self?.sourceQueue.async {
                do {
                    var pdfURLs: [URL] = []
                    var otherURLs: [URL] = []
                    for u in chosen {
                        var isDir: ObjCBool = false
                        if FileManager.default.fileExists(atPath: u.path, isDirectory: &isDir), !isDir.boolValue,
                           u.pathExtension.lowercased() == "pdf" {
                            pdfURLs.append(u)
                        } else {
                            otherURLs.append(u)
                        }
                    }
                    var imported: [[String: Any]] = []
                    for pdfURL in pdfURLs {
                        let wit = try SourceLibraryManager.shared.importPDFSource(
                            sourceURL: pdfURL,
                            docFolder: docFolder,
                            docTitle: docTitle,
                            preferredWitnessTitle: pdfURLs.count == 1 ? preferredTitle : nil
                        )
                        imported.append(wit)
                    }
                    if !otherURLs.isEmpty {
                        let wit = try SourceLibraryManager.shared.importImagesSource(
                            imageURLs: otherURLs,
                            docFolder: docFolder,
                            docTitle: docTitle,
                            preferredWitnessTitle: pdfURLs.isEmpty ? preferredTitle : nil
                        )
                        imported.append(wit)
                    }
                    DispatchQueue.main.async {
                        replyHandler(["attached": !imported.isEmpty, "witnesses": imported], nil)
                    }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }
        }
        if let win = window, win.isVisible {
            panel.beginSheetModal(for: win, completionHandler: finishOpen)
        } else {
            finishOpen(panel.runModal())
        }
    }

    private func handleSourceAttachPDF(body: [String: Any], replyHandler: @escaping (Any?, String?) -> Void) {
        let docFolder = (body["docFolder"] as? String) ?? ""
        let docTitle = (body["docTitle"] as? String) ?? "Untitled Text"
        let preferredTitle = body["witnessTitle"] as? String

        if let directPath = body["sourcePath"] as? String, !directPath.isEmpty {
            sourceQueue.async {
                do {
                    var wit = try SourceLibraryManager.shared.importPDFSource(
                        sourceURL: URL(fileURLWithPath: directPath),
                        docFolder: docFolder,
                        docTitle: docTitle,
                        preferredWitnessTitle: preferredTitle
                    )
                    wit["attached"] = true
                    DispatchQueue.main.async { replyHandler(wit, nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }
            return
        }

        let panel = NSOpenPanel()
        panel.title = "Attach PDF Edition or Facsimile to \"\(docTitle)\""
        panel.message = "The PDF will be organized inside your Library Sources folder in Finder."
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = [.pdf]

        let finishOpen: (NSApplication.ModalResponse) -> Void = { [weak self] response in
            guard response == .OK, let url = panel.url else {
                replyHandler(["attached": false], nil)
                return
            }
            self?.sourceQueue.async {
                do {
                    var wit = try SourceLibraryManager.shared.importPDFSource(
                        sourceURL: url,
                        docFolder: docFolder,
                        docTitle: docTitle,
                        preferredWitnessTitle: preferredTitle
                    )
                    wit["attached"] = true
                    DispatchQueue.main.async { replyHandler(wit, nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }
        }
        if let win = window, win.isVisible {
            panel.beginSheetModal(for: win, completionHandler: finishOpen)
        } else {
            finishOpen(panel.runModal())
        }
    }

    private func handleSourceAttachImages(body: [String: Any], replyHandler: @escaping (Any?, String?) -> Void) {
        let docFolder = (body["docFolder"] as? String) ?? ""
        let docTitle = (body["docTitle"] as? String) ?? "Untitled Text"
        let preferredTitle = body["witnessTitle"] as? String

        if let directPaths = body["sourcePaths"] as? [String], !directPaths.isEmpty {
            let urls = directPaths.map { URL(fileURLWithPath: $0) }
            sourceQueue.async {
                do {
                    var wit = try SourceLibraryManager.shared.importImagesSource(
                        imageURLs: urls,
                        docFolder: docFolder,
                        docTitle: docTitle,
                        preferredWitnessTitle: preferredTitle
                    )
                    wit["attached"] = true
                    DispatchQueue.main.async { replyHandler(wit, nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }
            return
        }

        let panel = NSOpenPanel()
        panel.title = "Attach Manuscript / Woodblock Images or Folder to \"\(docTitle)\""
        panel.message = "Select multiple image scans (.jpg, .png, .tif, .webp) or an entire scan folder."
        panel.canChooseFiles = true
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        panel.allowedContentTypes = [.image, .folder]

        let finishOpen: (NSApplication.ModalResponse) -> Void = { [weak self] response in
            guard response == .OK, !panel.urls.isEmpty else {
                replyHandler(["attached": false], nil)
                return
            }
            let chosen = panel.urls
            self?.sourceQueue.async {
                do {
                    var wit = try SourceLibraryManager.shared.importImagesSource(
                        imageURLs: chosen,
                        docFolder: docFolder,
                        docTitle: docTitle,
                        preferredWitnessTitle: preferredTitle
                    )
                    wit["attached"] = true
                    DispatchQueue.main.async { replyHandler(wit, nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }
        }
        if let win = window, win.isVisible {
            panel.beginSheetModal(for: win, completionHandler: finishOpen)
        } else {
            finishOpen(panel.runModal())
        }
    }

    private func openOrSyncSourcePopout(payload: [String: Any], bringToFront: Bool) {
        if sourcePopoutController == nil {
            let pop = SourcePopoutWindowController()
            pop.onEventFromPopout = { [weak self] ev in
                guard let self = self else { return }
                if let evName = ev["event"] as? String, evName == "dockBack" {
                    self.sourcePopoutController?.close()
                    self.sourcePopoutController = nil
                    self.runJS("if (window.__onSourcePopoutDockedBack) window.__onSourcePopoutDockedBack();")
                    return
                }
                if let data = try? JSONSerialization.data(withJSONObject: ev),
                   let json = String(data: data, encoding: .utf8) {
                    self.runJS("if (window.__onSourcePopoutEvent) window.__onSourcePopoutEvent(\(json));")
                }
            }
            pop.onWindowClosed = { [weak self] in
                guard let self = self else { return }
                self.sourcePopoutController = nil
                self.runJS("if (window.__onSourcePopoutClosed) window.__onSourcePopoutClosed();")
            }
            sourcePopoutController = pop
        }
        sourcePopoutController?.syncState(payload: payload)
        if bringToFront {
            sourcePopoutController?.showWindow(self)
            sourcePopoutController?.window?.makeKeyAndOrderFront(self)
        }
    }
}
