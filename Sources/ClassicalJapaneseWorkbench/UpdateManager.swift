import AppKit
import CryptoKit
import Foundation

/// Updates through GitHub Releases.
///
/// Releases are published (with `release.sh`) to a public GitHub repository, named in Info.plist
/// (`CJWUpdateRepo`, e.g. "xxbroger/classical-japanese-workbench-releases"). Each Mac release carries
///   Classical-Japanese-Workbench-<version>-mac.zip       the app
///   Classical-Japanese-Workbench-<version>-mac.zip.sig   Ed25519 signature of the zip's SHA-256
/// The app only installs an update whose signature matches the public key in Info.plist
/// (`CJWUpdatePublicKey`), so a download can't be swapped for something else.
///
/// Two kinds of download:
///   …-<version>-mac.zip            the whole app, including the bundled Python and OCR models (~300 MB);
///                                  made on the Mac with release.sh
///   …-<version>-mac-core-r<N>.zip  the app without Python and models (a few MB); made by GitHub Actions
///                                  (.github/workflows/test-build.yml) on every push. When installing it the
///                                  updater copies Python and the models over from the installed app.
///                                  N = CJWRuntimeVersion: a core build is only used by copies whose bundled
///                                  runtime has the same number (bump it when package.sh's Python packages
///                                  or models change, and publish a full release with release.sh).
/// GitHub "pre-releases" are test builds: only copies with "Receive Test Builds" turned on take them.
///
/// On launch (at most every 12 hours) and from "Check for Updates…", the app looks for the newest
/// release that has a Mac download. If it is newer, it asks; "Update and Restart" downloads it,
/// checks the signature, replaces the app and opens the new version. Library, settings and keys
/// live outside the app, so they are untouched.
final class UpdateManager: NSObject, URLSessionDownloadDelegate {
    static let shared = UpdateManager()

    private let defaults = UserDefaults.standard
    private let lastCheckKey = "CJWUpdateLastCheck"
    private let skipVersionKey = "CJWUpdateSkipVersion"
    private let autoCheckKey = "CJWUpdateAutoCheck"
    private let testBuildsKey = "CJWUpdateReceiveTestBuilds"

    /// Folders package.sh puts in Contents/Resources that core updates don't carry
    static let runtimeFolders = ["python", "ndlkotenocr-lite", "metom"]

    private var checking = false
    private var progressWindow: NSPanel?
    private var progressBar: NSProgressIndicator?
    private var progressLabel: NSTextField?
    private var downloadSession: URLSession?
    private var downloadCompletion: ((URL?, Error?) -> Void)?

    /// Asks the web interface to save everything before the app quits for an update
    var flushBeforeQuit: ((@escaping () -> Void) -> Void)?

    struct Release {
        let version: String
        let tag: String
        let notes: String
        let pageURL: URL?
        let zipURL: URL
        let sigURL: URL
        let zipName: String
        let isCore: Bool
        let isTestBuild: Bool
    }

    enum UpdateError: LocalizedError {
        case notConfigured
        case badResponse(String)
        case badSignature
        case badArchive(String)
        case cannotReplace(String)

        var errorDescription: String? {
            switch self {
            case .notConfigured: return "Updates are not set up in this copy of the app."
            case .badResponse(let m): return "Could not reach GitHub: \(m)"
            case .badSignature: return "The downloaded update could not be verified, so it was not installed."
            case .badArchive(let m): return "The downloaded update is damaged: \(m)"
            case .cannotReplace(let m): return m
            }
        }
    }

    // MARK: - Configuration

    private var repo: String {
        (Bundle.main.object(forInfoDictionaryKey: "CJWUpdateRepo") as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var publicKey: Curve25519.Signing.PublicKey? {
        guard let b64 = Bundle.main.object(forInfoDictionaryKey: "CJWUpdatePublicKey") as? String,
              let raw = Data(base64Encoded: b64.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        return try? Curve25519.Signing.PublicKey(rawRepresentation: raw)
    }

    var isConfigured: Bool { !repo.isEmpty && repo.contains("/") && publicKey != nil }

    var currentVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    /// Test builds (GitHub pre-releases) — for trying changes before everyone gets them
    var receiveTestBuilds: Bool {
        get { defaults.bool(forKey: testBuildsKey) }
        set { defaults.set(newValue, forKey: testBuildsKey) }
    }

    /// Version of the bundled Python + models (Info.plist CJWRuntimeVersion)
    var runtimeVersion: String {
        let v = (Bundle.main.object(forInfoDictionaryKey: "CJWRuntimeVersion") as? String ?? "1")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return v.isEmpty ? "1" : v
    }

    /// Shared copies carry Python inside the app; a copy built with build.sh uses the project folder instead
    var hasBundledRuntime: Bool {
        guard let res = Bundle.main.resourceURL else { return false }
        return FileManager.default.fileExists(atPath: res.appendingPathComponent("python").path)
    }

    var autoCheckEnabled: Bool {
        get { defaults.object(forKey: autoCheckKey) as? Bool ?? true }
        set { defaults.set(newValue, forKey: autoCheckKey) }
    }

    // MARK: - Version comparison ("1.10.0" > "1.9.2")

    static func compareVersions(_ a: String, _ b: String) -> ComparisonResult {
        func parts(_ s: String) -> [Int] {
            let clean = s.trimmingCharacters(in: CharacterSet(charactersIn: "vV ")).split(separator: "-").first.map(String.init) ?? s
            return clean.split(separator: ".").map { Int($0.filter { $0.isNumber }) ?? 0 }
        }
        let pa = parts(a), pb = parts(b)
        for i in 0..<max(pa.count, pb.count) {
            let x = i < pa.count ? pa[i] : 0
            let y = i < pb.count ? pb[i] : 0
            if x != y { return x < y ? .orderedAscending : .orderedDescending }
        }
        return .orderedSame
    }

    // MARK: - Checking

    /// Called at launch: quiet unless there is an update
    func checkInBackgroundIfDue() {
        guard isConfigured, autoCheckEnabled else { return }
        let interval: TimeInterval = receiveTestBuilds ? 3600 : 12 * 3600
        if let last = defaults.object(forKey: lastCheckKey) as? Date, Date().timeIntervalSince(last) < interval { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self] in
            self?.check(userInitiated: false)
        }
    }

    /// "Check for Updates…" menu item
    @objc func checkForUpdatesFromMenu(_ sender: Any?) {
        check(userInitiated: true)
    }

    /// "Receive Test Builds" menu item (a checkmark)
    @objc func toggleTestBuildsFromMenu(_ sender: Any?) {
        if receiveTestBuilds {
            receiveTestBuilds = false
            showInfo("Test builds turned off",
                     "You’ll only be offered versions released to everyone. (A test build you already installed stays until the next regular release.)")
            return
        }
        let alert = NSAlert()
        alert.messageText = "Receive test builds?"
        alert.informativeText = "Test builds are made automatically each time a change is published, before it is released to everyone. They let you try changes early, but haven’t been checked yet.\n\nYou’ll still be asked before anything is installed."
        alert.addButton(withTitle: "Turn On")
        alert.addButton(withTitle: "Cancel")
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        receiveTestBuilds = true
        check(userInitiated: true)
    }

    func check(userInitiated: Bool) {
        guard isConfigured else {
            if userInitiated { showInfo("Updates are not set up", UpdateError.notConfigured.localizedDescription) }
            return
        }
        guard !checking else { return }
        checking = true
        fetchLatestMacRelease { [weak self] result in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.checking = false
                self.defaults.set(Date(), forKey: self.lastCheckKey)
                switch result {
                case .failure(let err):
                    if userInitiated { self.showInfo("Could not check for updates", err.localizedDescription) }
                case .success(let release):
                    guard let release = release,
                          UpdateManager.compareVersions(release.version, self.currentVersion) == .orderedDescending else {
                        if userInitiated {
                            self.showInfo("You’re up to date", "Classical Japanese Workbench \(self.currentVersion) is the newest version.")
                        }
                        return
                    }
                    if !userInitiated, self.defaults.string(forKey: self.skipVersionKey) == release.version { return }
                    self.offer(release)
                }
            }
        }
    }

    private func fetchLatestMacRelease(_ done: @escaping (Result<Release?, Error>) -> Void) {
        guard let url = URL(string: "https://api.github.com/repos/\(repo)/releases?per_page=30") else {
            done(.failure(UpdateError.notConfigured)); return
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("ClassicalJapaneseWorkbench/\(currentVersion)", forHTTPHeaderField: "User-Agent")
        let includeTests = receiveTestBuilds
        let bundled = hasBundledRuntime
        let coreSuffix = "-mac-core-r\(runtimeVersion).zip"
        URLSession.shared.dataTask(with: req) { data, response, error in
            if let error = error { done(.failure(UpdateError.badResponse(error.localizedDescription))); return }
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard code == 200, let data = data,
                  let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
                done(.failure(UpdateError.badResponse(code == 404 ? "the releases page was not found" : "status \(code)")))
                return
            }
            var best: Release?
            for rel in list {
                let isTest = (rel["prerelease"] as? Bool) == true
                if (rel["draft"] as? Bool) == true || (isTest && !includeTests) { continue }
                let tag = (rel["tag_name"] as? String) ?? ""
                let version = tag.trimmingCharacters(in: CharacterSet(charactersIn: "vV"))
                let assets = (rel["assets"] as? [[String: Any]]) ?? []
                func asset(_ suffix: String) -> (String, URL)? {
                    for a in assets {
                        let name = (a["name"] as? String) ?? ""
                        if name.hasSuffix(suffix), let s = a["browser_download_url"] as? String, let u = URL(string: s) { return (name, u) }
                    }
                    return nil
                }
                func named(_ name: String) -> URL? {
                    for a in assets where (a["name"] as? String) == name {
                        if let s = a["browser_download_url"] as? String { return URL(string: s) }
                    }
                    return nil
                }
                // Prefer the small core download when it fits this copy's bundled Python and models
                var chosen: (zip: (String, URL), sig: URL, core: Bool)?
                for a in assets {
                    let name = (a["name"] as? String) ?? ""
                    let fits = bundled ? name.hasSuffix(coreSuffix) : (name.contains("-mac-core-r") && name.hasSuffix(".zip"))
                    if fits, let s = a["browser_download_url"] as? String, let u = URL(string: s), let sig = named(name + ".sig") {
                        chosen = (zip: (name, u), sig: sig, core: true)
                        break
                    }
                }
                if chosen == nil, let zip = asset("-mac.zip"), let sig = named(zip.0 + ".sig") {
                    chosen = (zip: zip, sig: sig, core: false)
                }
                guard let pick = chosen else { continue }
                let zip = pick.zip
                let r = Release(
                    version: version,
                    tag: tag,
                    notes: (rel["body"] as? String) ?? "",
                    pageURL: (rel["html_url"] as? String).flatMap(URL.init(string:)),
                    zipURL: zip.1,
                    sigURL: pick.sig,
                    zipName: zip.0,
                    isCore: pick.core,
                    isTestBuild: isTest
                )
                if best == nil || UpdateManager.compareVersions(r.version, best!.version) == .orderedDescending { best = r }
            }
            done(.success(best))
        }.resume()
    }

    // MARK: - Asking

    private func offer(_ release: Release) {
        let alert = NSAlert()
        alert.messageText = "A new version of Classical Japanese Workbench is available"
        var notes = release.notes.trimmingCharacters(in: .whitespacesAndNewlines)
        if notes.count > 900 { notes = String(notes.prefix(900)) + "…" }
        alert.informativeText = "Version \(release.version)\(release.isTestBuild ? " (test build)" : "") is ready (you have \(currentVersion)).\n\n"
            + (notes.isEmpty ? "" : "What’s new:\n\(notes)\n\n")
            + "Your library, notes and settings are kept. The app will restart."
        alert.addButton(withTitle: "Update and Restart")
        alert.addButton(withTitle: "Later")
        alert.addButton(withTitle: "Skip This Version")
        NSApp.activate(ignoringOtherApps: true)
        switch alert.runModal() {
        case .alertFirstButtonReturn:
            install(release)
        case .alertThirdButtonReturn:
            defaults.set(release.version, forKey: skipVersionKey)
        default:
            break
        }
    }

    // MARK: - Installing

    private var installedAppURL: URL { Bundle.main.bundleURL.standardizedFileURL }

    private func install(_ release: Release) {
        let appURL = installedAppURL
        if appURL.path.contains("/AppTranslocation/") {
            showInfo("Move the app to Applications first",
                     "This copy is running from a temporary location macOS uses for downloaded apps, so it can’t update itself. Drag Classical Japanese Workbench into your Applications folder, open it from there, and choose Check for Updates… again.")
            return
        }
        let parent = appURL.deletingLastPathComponent().path
        guard FileManager.default.isWritableFile(atPath: parent) else {
            showInfo("The update can’t be installed automatically",
                     "Your Mac account can’t change apps in “\(parent)”. The download page will open; install the new version by hand, or ask an administrator.")
            if let page = release.pageURL { NSWorkspace.shared.open(page) }
            return
        }

        showProgress("Downloading version \(release.version)…")
        download(release.sigURL) { [weak self] sigFile, sigErr in
            guard let self = self else { return }
            guard let sigFile = sigFile, sigErr == nil,
                  let sigText = try? String(contentsOf: sigFile, encoding: .utf8),
                  let signature = Data(base64Encoded: sigText.trimmingCharacters(in: .whitespacesAndNewlines)) else {
                self.fail(sigErr ?? UpdateError.badSignature); return
            }
            self.download(release.zipURL) { zipFile, zipErr in
                guard let zipFile = zipFile, zipErr == nil else { self.fail(zipErr ?? UpdateError.badArchive("download failed")); return }
                DispatchQueue.global(qos: .userInitiated).async {
                    do {
                        let staged = try self.verifyAndUnpack(zip: zipFile, signature: signature, expectedVersion: release.version, isCore: release.isCore)
                        DispatchQueue.main.async { self.replaceAndRelaunch(with: staged) }
                    } catch {
                        DispatchQueue.main.async { self.fail(error) }
                    }
                }
            }
        }
    }

    private func download(_ url: URL, completion: @escaping (URL?, Error?) -> Void) {
        downloadCompletion = completion
        let session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
        downloadSession = session
        session.downloadTask(with: url).resume()
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard totalBytesExpectedToWrite > 0 else { return }
        progressBar?.isIndeterminate = false
        progressBar?.doubleValue = Double(totalBytesWritten) / Double(totalBytesExpectedToWrite) * 100
        let mb = Double(totalBytesWritten) / 1_048_576, total = Double(totalBytesExpectedToWrite) / 1_048_576
        if total > 1 { progressLabel?.stringValue = String(format: "Downloading… %.0f of %.0f MB", mb, total) }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // The file at `location` is removed when this returns: keep a copy
        let keep = FileManager.default.temporaryDirectory.appendingPathComponent("cjw-update-\(UUID().uuidString)")
        do {
            if let http = downloadTask.response as? HTTPURLResponse, http.statusCode != 200 {
                throw UpdateError.badResponse("status \(http.statusCode)")
            }
            try FileManager.default.moveItem(at: location, to: keep)
            let done = downloadCompletion
            downloadCompletion = nil
            done?(keep, nil)
        } catch {
            let done = downloadCompletion
            downloadCompletion = nil
            done?(nil, error)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        session.finishTasksAndInvalidate()
        if let error = error, let done = downloadCompletion {
            downloadCompletion = nil
            done(nil, error)
        }
    }

    private func verifyAndUnpack(zip: URL, signature: Data, expectedVersion: String, isCore: Bool) throws -> URL {
        guard let key = publicKey else { throw UpdateError.notConfigured }
        // Signature covers the SHA-256 of the whole zip (hashed in chunks: the app is a few hundred MB)
        let digest = try UpdateManager.sha256(of: zip)
        guard key.isValidSignature(signature, for: digest) else { throw UpdateError.badSignature }

        let fm = FileManager.default
        let stageDir = fm.temporaryDirectory.appendingPathComponent("cjw-update-app-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: stageDir, withIntermediateDirectories: true)
        let unzip = Process()
        unzip.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        unzip.arguments = ["-x", "-k", zip.path, stageDir.path]
        try unzip.run()
        unzip.waitUntilExit()
        try? fm.removeItem(at: zip)
        guard unzip.terminationStatus == 0 else { throw UpdateError.badArchive("could not unpack") }

        let apps = (try? fm.contentsOfDirectory(at: stageDir, includingPropertiesForKeys: nil))?.filter { $0.pathExtension == "app" } ?? []
        guard let newApp = apps.first,
              let info = NSDictionary(contentsOf: newApp.appendingPathComponent("Contents/Info.plist")),
              (info["CFBundleIdentifier"] as? String) == Bundle.main.bundleIdentifier else {
            throw UpdateError.badArchive("it does not contain this app")
        }
        let newVersion = (info["CFBundleShortVersionString"] as? String) ?? ""
        guard UpdateManager.compareVersions(newVersion, expectedVersion) == .orderedSame else {
            throw UpdateError.badArchive("unexpected version \(newVersion)")
        }
        if isCore {
            DispatchQueue.main.async { self.progressLabel?.stringValue = "Preparing the new version…" }
            try graftRuntime(from: installedAppURL, into: newApp)
        }
        return newApp
    }

    /// A core update has no Python or OCR models: copy them from the installed app (on APFS these are
    /// instant clones), keeping any file the update itself brings (e.g. newer worker scripts).
    private func graftRuntime(from oldApp: URL, into newApp: URL) throws {
        let fm = FileManager.default
        let oldRes = oldApp.appendingPathComponent("Contents/Resources", isDirectory: true)
        let newRes = newApp.appendingPathComponent("Contents/Resources", isDirectory: true)
        var changed = false
        for name in UpdateManager.runtimeFolders {
            let src = oldRes.appendingPathComponent(name, isDirectory: true)
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: src.path, isDirectory: &isDir), isDir.boolValue else { continue }
            let dst = newRes.appendingPathComponent(name, isDirectory: true)
            if !fm.fileExists(atPath: dst.path) {
                try fm.copyItem(at: src, to: dst)
                changed = true
                continue
            }
            for child in try fm.contentsOfDirectory(atPath: src.path) {
                let target = dst.appendingPathComponent(child)
                // attributesOfItem doesn't follow links, so a link counts as present
                if (try? fm.attributesOfItem(atPath: target.path)) == nil {
                    try fm.copyItem(at: src.appendingPathComponent(child), to: target)
                    changed = true
                }
            }
        }
        guard changed else { return }
        // The app's seal now covers different files: sign it again (ad hoc, like package.sh does)
        let sign = Process()
        sign.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
        sign.arguments = ["--force", "--sign", "-", "--timestamp=none", newApp.path]
        sign.standardOutput = FileHandle.nullDevice
        sign.standardError = FileHandle.nullDevice
        try sign.run()
        sign.waitUntilExit()
    }

    static func sha256(of file: URL) throws -> Data {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hasher = SHA256()
        while true {
            let chunk = try handle.read(upToCount: 8 * 1_048_576) ?? Data()
            if chunk.isEmpty { break }
            hasher.update(data: chunk)
        }
        return Data(hasher.finalize())
    }

    /// A small script waits for this app to quit, swaps in the new copy (keeping the old one until
    /// the swap succeeded), clears the download flag and opens the new version.
    private func replaceAndRelaunch(with newApp: URL) {
        progressLabel?.stringValue = "Installing…"
        let dest = installedAppURL.path
        let script = """
        #!/bin/bash
        PID=\(ProcessInfo.processInfo.processIdentifier)
        DEST="$1"; NEW="$2"; OLD="$1.previous-version"
        for i in $(seq 1 120); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
        rm -rf "$OLD"
        if mv "$DEST" "$OLD"; then
          if mv "$NEW" "$DEST"; then
            rm -rf "$OLD"
          else
            mv "$OLD" "$DEST"
          fi
        fi
        xattr -dr com.apple.quarantine "$DEST" 2>/dev/null
        open "$DEST"
        rm -rf "$(dirname "$NEW")"
        """
        let scriptURL = FileManager.default.temporaryDirectory.appendingPathComponent("cjw-install-update-\(UUID().uuidString).sh")
        do {
            try script.write(to: scriptURL, atomically: true, encoding: .utf8)
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/bin/bash")
            p.arguments = [scriptURL.path, dest, newApp.path]
            try p.run()
        } catch {
            fail(UpdateError.cannotReplace("The update was downloaded but could not be installed: \(error.localizedDescription)"))
            return
        }
        let quit = {
            self.hideProgress()
            NSApp.terminate(nil)
        }
        if let flush = flushBeforeQuit {
            flush { DispatchQueue.main.asyncAfter(deadline: .now() + 0.8, execute: quit) }
        } else {
            quit()
        }
    }

    // MARK: - UI

    private func showProgress(_ text: String) {
        let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 380, height: 96), styleMask: [.titled], backing: .buffered, defer: false)
        panel.title = "Updating Classical Japanese Workbench"
        let label = NSTextField(labelWithString: text)
        label.frame = NSRect(x: 20, y: 56, width: 340, height: 20)
        let bar = NSProgressIndicator(frame: NSRect(x: 20, y: 26, width: 340, height: 20))
        bar.isIndeterminate = true
        bar.minValue = 0
        bar.maxValue = 100
        bar.startAnimation(nil)
        panel.contentView?.addSubview(label)
        panel.contentView?.addSubview(bar)
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        progressWindow = panel
        progressBar = bar
        progressLabel = label
    }

    private func hideProgress() {
        progressWindow?.orderOut(nil)
        progressWindow = nil
        progressBar = nil
        progressLabel = nil
    }

    private func fail(_ error: Error) {
        hideProgress()
        showInfo("The update was not installed", error.localizedDescription)
    }

    func showInfo(_ title: String, _ message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    // MARK: - Release signing (used by release.sh through the app's command line)

    /// `ClassicalJapaneseWorkbench --release-keygen <keyfile>`: creates the signing key (keep it private!)
    /// and prints the public key to put in Info.plist.
    static func cliKeygen(keyPath: String) -> Int32 {
        let url = URL(fileURLWithPath: keyPath)
        if FileManager.default.fileExists(atPath: url.path) {
            fputs("A key already exists at \(keyPath); not overwriting it.\n", stderr)
            return 1
        }
        let key = Curve25519.Signing.PrivateKey()
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try key.rawRepresentation.base64EncodedString().write(to: url, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        } catch {
            fputs("Could not write the key: \(error)\n", stderr)
            return 1
        }
        print(key.publicKey.rawRepresentation.base64EncodedString())
        return 0
    }

    /// `ClassicalJapaneseWorkbench --release-pubkey <keyfile>`: prints the public key
    static func cliPublicKey(keyPath: String) -> Int32 {
        guard let text = try? String(contentsOfFile: keyPath, encoding: .utf8),
              let raw = Data(base64Encoded: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw) else {
            fputs("Could not read the signing key at \(keyPath)\n", stderr)
            return 1
        }
        print(key.publicKey.rawRepresentation.base64EncodedString())
        return 0
    }

    /// `ClassicalJapaneseWorkbench --release-sign <keyfile> <zip>`: prints the signature for the .sig file
    static func cliSign(keyPath: String, filePath: String) -> Int32 {
        guard let text = try? String(contentsOfFile: keyPath, encoding: .utf8),
              let raw = Data(base64Encoded: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw) else {
            fputs("Could not read the signing key at \(keyPath)\n", stderr)
            return 1
        }
        do {
            let digest = try sha256(of: URL(fileURLWithPath: filePath))
            let sig = try key.signature(for: digest)
            guard key.publicKey.isValidSignature(sig, for: digest) else { return 1 }
            print(sig.base64EncodedString())
            return 0
        } catch {
            fputs("Could not sign \(filePath): \(error)\n", stderr)
            return 1
        }
    }
}

extension UpdateManager: NSMenuItemValidation {
    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        if menuItem.action == #selector(toggleTestBuildsFromMenu(_:)) {
            menuItem.state = receiveTestBuilds ? .on : .off
        }
        return true
    }
}
