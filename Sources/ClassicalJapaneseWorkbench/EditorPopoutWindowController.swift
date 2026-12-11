import AppKit
import WebKit

/// The Sentence Editor in its own window ("⧉ Window" in the editor's header).
///
/// It runs a second copy of the app's web interface that shows only the editor
/// (`window.__CJW_EDITOR_POPOUT__`). It starts from the main window's current library,
/// and every bridge action goes through `MainWindowController.handleEditorPopoutAction`:
/// edits are handed to the main window, which saves them; both windows follow the same sentence.
final class EditorPopoutWindowController: NSWindowController, NSWindowDelegate, WKScriptMessageHandlerWithReply, WKUIDelegate, WKNavigationDelegate {
    private(set) var webView: WorkbenchWebView!
    private var isLoaded = false
    private let dictSchemeHandler = DictSchemeHandler()
    private let sourceSchemeHandler = SourceSchemeHandler()

    var onAction: ((String, [String: Any], @escaping (Any?, String?) -> Void) -> Void)?
    var onClosed: (() -> Void)?

    init(html: String, nextTo mainWindow: NSWindow?) {
        let screen = mainWindow?.screen ?? NSScreen.main
        let visible = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width = min(1100, visible.width * 0.55)
        let height = min(760, visible.height * 0.75)
        let frame = NSRect(
            x: visible.maxX - width - 24,
            y: visible.minY + 40,
            width: width,
            height: height
        )

        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
        let win = NSWindow(contentRect: frame, styleMask: style, backing: .buffered, defer: false)
        win.title = "Sentence Editor"
        win.appearance = NSAppearance(named: .aqua)
        win.minSize = NSSize(width: 560, height: 360)
        win.tabbingMode = .disallowed
        win.backgroundColor = NSColor(calibratedRed: 0.953, green: 0.937, blue: 0.902, alpha: 1.0)
        win.setFrameAutosaveName("ClassicalJapaneseWorkbenchEditorPopout")

        super.init(window: win)
        win.delegate = self

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.setURLSchemeHandler(dictSchemeHandler, forURLScheme: "dict")
        config.setURLSchemeHandler(sourceSchemeHandler, forURLScheme: "source")

        let contentController = WKUserContentController()
        contentController.addScriptMessageHandler(self, contentWorld: .page, name: "workbench")
        let flagScript = WKUserScript(
            source: "window.__IS_NATIVE_MAC_APP__ = true; window.__CJW_EDITOR_POPOUT__ = true; if (document.documentElement) document.documentElement.classList.add('cw-popout-window');",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        contentController.addUserScript(flagScript)
        config.userContentController = contentController

        webView = WorkbenchWebView(frame: win.contentView?.bounds ?? .zero, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsMagnification = false
        webView.underPageBackgroundColor = NSColor(calibratedRed: 0.953, green: 0.937, blue: 0.902, alpha: 1.0)
        win.contentView = webView

        webView.loadHTMLString(html, baseURL: URL(string: "app://workbench.local/"))
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func setDocTitle(_ title: String?) {
        let t = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        window?.title = t.isEmpty ? "Sentence Editor" : "Sentence Editor — \(t)"
    }

    /// Calls `window.<fn>(<payload as JSON>)` in the editor window (ignored until it has loaded;
    /// it asks for the current sentence itself when it starts).
    func callJS(_ fn: String, payload: Any) {
        guard isLoaded,
              JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("if (window.\(fn)) window.\(fn)(\(json));", completionHandler: nil)
    }

    private func runJS(_ script: String) {
        guard isLoaded else { return }
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    // MARK: - Bridge

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame,
              message.name == "workbench",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            replyHandler(nil, "Invalid message format")
            return
        }
        guard let handler = onAction else {
            replyHandler(nil, "The main window is not available")
            return
        }
        handler(action, body, replyHandler)
    }

    // MARK: - Window

    func windowWillClose(_ notification: Notification) {
        // The content controller keeps its message handler (this object) alive: release it
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        let closed = onClosed
        onClosed = nil
        onAction = nil
        closed?()
    }

    // MARK: - Navigation (local content only)

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allowed: Set<String> = ["app", "dict", "source", "file", "about", "data", "blob"]
        if let scheme = navigationAction.request.url?.scheme?.lowercased(), allowed.contains(scheme) {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isLoaded = true
    }

    // MARK: - Menu commands while this window is in front

    @objc func menuUndo(_ sender: Any?) {
        runJS("if (window.__nativeMenuUndo) window.__nativeMenuUndo();")
    }

    @objc func menuRedo(_ sender: Any?) {
        runJS("if (window.__nativeMenuRedo) window.__nativeMenuRedo();")
    }

    @objc func menuDictLookupSelection(_ sender: Any?) {
        runJS("if (window.quickLookupActiveSelection) window.quickLookupActiveSelection();")
    }

    // MARK: - JS alert / confirm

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
            alert.beginSheetModal(for: win) { resp in completionHandler(resp == .alertFirstButtonReturn) }
        } else {
            completionHandler(alert.runModal() == .alertFirstButtonReturn)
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
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        if let win = window, win.isVisible {
            alert.beginSheetModal(for: win) { resp in
                completionHandler(resp == .alertFirstButtonReturn ? field.stringValue : nil)
            }
        } else {
            completionHandler(alert.runModal() == .alertFirstButtonReturn ? field.stringValue : nil)
        }
    }
}
