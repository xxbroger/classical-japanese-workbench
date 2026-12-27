import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var mainWindowController: MainWindowController?
    private var pendingOpenFileURLs: [URL] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Set here too, so the Dock shows the right icon at once after an update changes it
        if let icon = Bundle.main.url(forResource: "AppIcon", withExtension: "icns").flatMap(NSImage.init(contentsOf:)) {
            NSApp.applicationIconImage = icon
        }
        setupMainMenu()
        AppAppearance.applySaved()

        let controller = MainWindowController()
        mainWindowController = controller
        controller.showWindow(self)
        controller.window?.makeKeyAndOrderFront(self)
        NSApp.activate(ignoringOtherApps: true)

        // Updates from GitHub Releases: save everything first, then look for a new version
        UpdateManager.shared.flushBeforeQuit = { [weak controller] done in
            guard let controller = controller else { done(); return }
            controller.flushWebStateForUpdate(completion: done)
        }
        UpdateManager.shared.checkInBackgroundIfDue()

        if !pendingOpenFileURLs.isEmpty {
            let queued = pendingOpenFileURLs
            pendingOpenFileURLs.removeAll()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                for url in queued {
                    controller.importExternalFile(at: url)
                }
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationWillTerminate(_ notification: Notification) {
        MetomService.shared.shutdown()
        ParseqCropService.shared.shutdown()
        StorageManager.shared.flushPendingWrites()
    }

    func application(_ sender: NSApplication, openFiles filenames: [String]) {
        for path in filenames {
            let lower = path.lowercased()
            guard lower.hasSuffix(".json") || lower.hasSuffix(".md") || lower.hasSuffix(".markdown") else { continue }
            let url = URL(fileURLWithPath: path)
            if let controller = mainWindowController {
                controller.importExternalFile(at: url)
            } else {
                pendingOpenFileURLs.append(url)
            }
        }
        sender.reply(toOpenOrPrint: .success)
    }

    // MARK: - Native macOS Menu Bar

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        // 1. Application Menu
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenuItem.submenu = appMenu

        let aboutItem = NSMenuItem(
            title: "About Classical Japanese Workbench",
            action: #selector(showAboutPanel(_:)),
            keyEquivalent: ""
        )
        aboutItem.target = self
        appMenu.addItem(aboutItem)

        let legalItem = NSMenuItem(
            title: "License and Credits",
            action: #selector(showLicenseAndCredits(_:)),
            keyEquivalent: ""
        )
        legalItem.target = self
        appMenu.addItem(legalItem)

        let updateItem = NSMenuItem(
            title: "Check for Updates…",
            action: #selector(UpdateManager.checkForUpdatesFromMenu(_:)),
            keyEquivalent: ""
        )
        updateItem.target = UpdateManager.shared
        appMenu.addItem(updateItem)

        let testBuildsItem = NSMenuItem(
            title: "Receive Test Builds",
            action: #selector(UpdateManager.toggleTestBuildsFromMenu(_:)),
            keyEquivalent: ""
        )
        testBuildsItem.target = UpdateManager.shared
        appMenu.addItem(testBuildsItem)
        appMenu.addItem(.separator())

        let settingsItem = NSMenuItem(
            title: "Settings…",
            action: #selector(MainWindowController.menuOpenSettings(_:)),
            keyEquivalent: ","
        )
        settingsItem.keyEquivalentModifierMask = [.command]
        appMenu.addItem(settingsItem)

        let revealSourcesItem = NSMenuItem(
            title: "Reveal Attachments Folder in Finder",
            action: #selector(MainWindowController.menuRevealSourcesFolder(_:)),
            keyEquivalent: "L"
        )
        revealSourcesItem.keyEquivalentModifierMask = [.command, .shift]
        appMenu.addItem(revealSourcesItem)

        let revealDataItem = NSMenuItem(
            title: "Reveal Local Data Folder in Finder",
            action: #selector(MainWindowController.menuRevealDataFolder(_:)),
            keyEquivalent: "D"
        )
        revealDataItem.keyEquivalentModifierMask = [.command, .shift]
        appMenu.addItem(revealDataItem)
        appMenu.addItem(.separator())

        appMenu.addItem(withTitle: "Hide Classical Japanese Workbench", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = NSMenuItem(title: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(hideOthers)
        appMenu.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit Classical Japanese Workbench", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        // 2. File Menu
        let fileMenuItem = NSMenuItem()
        mainMenu.addItem(fileMenuItem)
        let fileMenu = NSMenu(title: "File")
        fileMenuItem.submenu = fileMenu

        fileMenu.addItem(withTitle: "New Text…", action: #selector(MainWindowController.menuNewText(_:)), keyEquivalent: "n")
        let newFolder = NSMenuItem(title: "New Folder…", action: #selector(MainWindowController.menuNewFolder(_:)), keyEquivalent: "N")
        newFolder.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(newFolder)

        let attachSources = NSMenuItem(title: "Attach / Manage Attachments…", action: #selector(MainWindowController.menuManageSources(_:)), keyEquivalent: "o")
        attachSources.keyEquivalentModifierMask = [.command, .option]
        fileMenu.addItem(attachSources)

        let importPdf = NSMenuItem(title: "Extract Text from PDF / OCR…", action: #selector(MainWindowController.menuImportPDF(_:)), keyEquivalent: "P")
        importPdf.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(importPdf)

        fileMenu.addItem(NSMenuItem(title: "Extract and Import with External AI…", action: #selector(MainWindowController.menuImportWithOwnAI(_:)), keyEquivalent: ""))

        let feedRaw = NSMenuItem(title: "Feed / Edit Raw Text…", action: #selector(MainWindowController.menuFeedRawText(_:)), keyEquivalent: "R")
        feedRaw.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(feedRaw)

        let editInfo = NSMenuItem(title: "Edit Text Info…", action: #selector(MainWindowController.menuEditTextInfo(_:)), keyEquivalent: "i")
        editInfo.keyEquivalentModifierMask = [.command]
        fileMenu.addItem(editInfo)

        fileMenu.addItem(.separator())
        fileMenu.addItem(withTitle: "Import / Restore Backup (.json)…", action: #selector(MainWindowController.menuImportBackup(_:)), keyEquivalent: "o")
        fileMenu.addItem(withTitle: "Save Full Backup (.json)…", action: #selector(MainWindowController.menuSaveBackup(_:)), keyEquivalent: "s")

        fileMenu.addItem(.separator())
        let exportWord = NSMenuItem(title: "Export Word Document (.docx)…", action: #selector(MainWindowController.menuExportWord(_:)), keyEquivalent: "E")
        exportWord.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(exportWord)

        let exportMd = NSMenuItem(title: "Export Markdown (.md)…", action: #selector(MainWindowController.menuExportMarkdown(_:)), keyEquivalent: "M")
        exportMd.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(exportMd)

        fileMenu.addItem(.separator())
        fileMenu.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")

        // 3. Edit Menu
        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenuItem.submenu = editMenu

        editMenu.addItem(withTitle: "Undo", action: #selector(MainWindowController.menuUndo(_:)), keyEquivalent: "z")
        let redoItem = NSMenuItem(title: "Redo", action: #selector(MainWindowController.menuRedo(_:)), keyEquivalent: "Z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(redoItem)
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

        // 4. View Menu
        let viewMenuItem = NSMenuItem()
        mainMenu.addItem(viewMenuItem)
        let viewMenu = NSMenu(title: "View")
        viewMenuItem.submenu = viewMenu

        viewMenu.addItem(withTitle: "Show 原文 (Original Text)", action: #selector(MainWindowController.menuViewPrimary(_:)), keyEquivalent: "1")
        viewMenu.addItem(withTitle: "Show 書き下し (Kakikudashi)", action: #selector(MainWindowController.menuViewKakikudashi(_:)), keyEquivalent: "2")
        let toggleEn = NSMenuItem(title: "Toggle English Translation Pane", action: #selector(MainWindowController.menuToggleEnglishPane(_:)), keyEquivalent: "3")
        viewMenu.addItem(toggleEn)

        let toggleSourcePane = NSMenuItem(title: "Toggle Attachments Viewer", action: #selector(MainWindowController.menuToggleSourceViewer(_:)), keyEquivalent: "4")
        viewMenu.addItem(toggleSourcePane)

        let toggleKkLayer = NSMenuItem(title: "Enable / Hide 書き下し Layer for Text", action: #selector(MainWindowController.menuToggleKakikudashiLayer(_:)), keyEquivalent: "K")
        toggleKkLayer.keyEquivalentModifierMask = [.command, .shift]
        viewMenu.addItem(toggleKkLayer)

        viewMenu.addItem(.separator())
        let toggleSidebar = NSMenuItem(title: "Toggle Library Sidebar", action: #selector(MainWindowController.menuToggleSidebar(_:)), keyEquivalent: "s")
        toggleSidebar.keyEquivalentModifierMask = [.command, .control]
        viewMenu.addItem(toggleSidebar)

        let toggleNotes = NSMenuItem(title: "Toggle Notes & Comments Panel", action: #selector(MainWindowController.menuToggleNotesRail(_:)), keyEquivalent: "n")
        toggleNotes.keyEquivalentModifierMask = [.command, .option]
        viewMenu.addItem(toggleNotes)

        let lookupWord = NSMenuItem(title: "Quick Lookup Selected Word", action: #selector(MainWindowController.menuDictLookupSelection(_:)), keyEquivalent: "d")
        lookupWord.keyEquivalentModifierMask = [.command]
        viewMenu.addItem(lookupWord)

        let toggleDictPanel = NSMenuItem(title: "Toggle Dictionary Panel", action: #selector(MainWindowController.menuToggleDictionaryPanel(_:)), keyEquivalent: "d")
        toggleDictPanel.keyEquivalentModifierMask = [.command, .option]
        viewMenu.addItem(toggleDictPanel)

        let toggleAiPanel = NSMenuItem(title: "Toggle AI Agent Panel", action: #selector(MainWindowController.menuToggleAIAgent(_:)), keyEquivalent: "a")
        toggleAiPanel.keyEquivalentModifierMask = [.command, .option]
        viewMenu.addItem(toggleAiPanel)

        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "Bigger Text", action: #selector(MainWindowController.menuZoomIn(_:)), keyEquivalent: "=")
        viewMenu.addItem(withTitle: "Smaller Text", action: #selector(MainWindowController.menuZoomOut(_:)), keyEquivalent: "-")
        viewMenu.addItem(withTitle: "Reset Text Sizes", action: #selector(MainWindowController.menuResetZoom(_:)), keyEquivalent: "0")

        viewMenu.addItem(.separator())
        let fullScreen = NSMenuItem(title: "Toggle Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fullScreen.keyEquivalentModifierMask = [.command, .control]
        viewMenu.addItem(fullScreen)

        // 5. Window Menu
        let windowMenuItem = NSMenuItem()
        mainMenu.addItem(windowMenuItem)
        let windowMenu = NSMenu(title: "Window")
        windowMenuItem.submenu = windowMenu
        windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windowMenu.addItem(.separator())
        windowMenu.addItem(withTitle: "Bring All to Front", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windowMenu

        NSApp.mainMenu = mainMenu
    }

    @objc private func showAboutPanel(_ sender: Any?) {
        let credits = NSAttributedString(
            string: "Local single-user macOS workbench for reading, parsing, annotating, and translating Classical Japanese texts.\n\nOpen source under the MIT License; see License and Credits (app menu) for the terms and for the components by others it includes.\n\nData is stored locally in:\n\(StorageManager.shared.baseDirectoryURL.path)",
            attributes: [
                .font: NSFont.systemFont(ofSize: 11.5),
                .foregroundColor: NSColor.secondaryLabelColor
            ]
        )
        // Version and copyright come from Info.plist (CFBundleShortVersionString, NSHumanReadableCopyright)
        let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? ""
        NSApp.orderFrontStandardAboutPanel(options: [
            .applicationName: "Classical Japanese Workbench",
            .applicationVersion: version,
            .credits: credits
        ])
    }

    /// Opens the licence and third-party credits shipped in WebUI (LICENSE.txt, THIRD-PARTY-NOTICES.txt;
    /// the Windows app ships the same two files)
    @objc private func showLicenseAndCredits(_ sender: Any?) {
        guard let dir = MainWindowController.resolveWebUIDirectory() else { return }
        for name in ["THIRD-PARTY-NOTICES.txt", "LICENSE.txt"] {
            let url = dir.appendingPathComponent(name)
            if FileManager.default.fileExists(atPath: url.path) { NSWorkspace.shared.open(url) }
        }
    }
}
