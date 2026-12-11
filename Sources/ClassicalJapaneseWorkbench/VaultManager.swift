import AppKit
import Foundation

/// Library Vault (Obsidian-style): the whole library lives as ordinary files in a folder the user chooses.
///
///   <Vault>/
///     .workbench/vault.json            library ids / names / order, kun selections
///     .workbench/trash/<stamp>/...     texts deleted in the app (never hard-deleted)
///     <Library>/<Folder>/<Sub…>/<Text Title>/
///        text.md                       readable Markdown + embedded lossless JSON
///        Edition Scan.pdf              attachments (witness relPaths are vault-relative)
///
/// The vault logic itself (what goes where) lives in `WebUI/vault-native.js`, the same design as the
/// web edition's `vault-browser.js`. This class only offers safe, vault-scoped file operations over the
/// `workbench` bridge (`vault…` actions) and remembers which vault is open.
/// While a vault is open, `SourceLibraryManager`'s root folder is the vault folder, so attachments
/// are imported straight into each text's folder.
final class VaultManager {
    static let shared = VaultManager()

    static let textFileName = "text.md"
    static let metaDirName = ".workbench"

    private let lock = NSLock()
    private let configURL: URL
    private let queue = DispatchQueue(label: "edu.berkeley.local.ClassicalJapaneseWorkbench.vault", qos: .userInitiated)

    private var vaultPath: String?
    private var active = false
    private var pendingJSON: String?
    /// Folders the user picked in the open panel during this session (only these, or the configured vault, can be activated)
    private var approvedPaths = Set<String>()

    private init() {
        configURL = StorageManager.shared.baseDirectoryURL.appendingPathComponent("vault_config.json")
        loadConfig()
    }

    // MARK: - Config

    private func loadConfig() {
        guard let data = try? Data(contentsOf: configURL),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        if let p = obj["vaultPath"] as? String, !p.isEmpty {
            vaultPath = (p as NSString).expandingTildeInPath
        }
        active = (obj["active"] as? Bool) ?? false
        if vaultPath == nil { active = false }
        if let pending = obj["pending"] as? String, !pending.isEmpty {
            pendingJSON = pending
        }
    }

    /// Call with `lock` held.
    private func saveConfigLocked() {
        let payload: [String: Any] = [
            "vaultPath": vaultPath ?? "",
            "active": active,
            "pending": pendingJSON ?? ""
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted]) {
            try? data.write(to: configURL, options: .atomic)
        }
    }

    private var activeRootURL: URL? {
        lock.lock()
        defer { lock.unlock() }
        guard active, let p = vaultPath else { return nil }
        return URL(fileURLWithPath: p, isDirectory: true).standardizedFileURL
    }

    func infoPayload() -> [String: Any] {
        lock.lock()
        let path = vaultPath ?? ""
        let isActive = active
        let pending = pendingJSON ?? ""
        lock.unlock()
        var isDir: ObjCBool = false
        let exists = !path.isEmpty && FileManager.default.fileExists(atPath: path, isDirectory: &isDir) && isDir.boolValue
        return [
            "active": isActive,
            "path": path,
            "name": path.isEmpty ? "" : (path as NSString).lastPathComponent,
            "exists": exists,
            "pending": pending
        ]
    }

    // MARK: - Path safety

    enum VaultError: LocalizedError {
        case notActive
        case badPath(String)
        case notApproved
        case exists(String)
        case missing(String)

        var errorDescription: String? {
            switch self {
            case .notActive: return "No library vault is open."
            case .badPath(let p): return "Invalid vault path: \(p)"
            case .notApproved: return "Choose the vault folder first."
            case .exists(let p): return "Something already exists at \(p)."
            case .missing(let p): return "Not found in the vault: \(p)"
            }
        }
    }

    /// Resolves a vault-relative path ("Library/Folder/Text/text.md"); refuses anything that could leave the vault.
    private func resolve(_ rel: String) throws -> URL {
        guard let root = activeRootURL else { throw VaultError.notActive }
        let segs = rel.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        for s in segs where s == "." || s == ".." || s.contains("\0") {
            throw VaultError.badPath(rel)
        }
        var url = root
        for s in segs { url.appendPathComponent(s) }
        url = url.standardizedFileURL
        let rootPath = root.path
        guard url.path == rootPath || url.path.hasPrefix(rootPath.hasSuffix("/") ? rootPath : rootPath + "/") else {
            throw VaultError.badPath(rel)
        }
        return url
    }

    private static func isHiddenName(_ n: String) -> Bool {
        return n.isEmpty || n.hasPrefix(".") || n.hasPrefix("~$") || n == "Thumbs.db" || n == "desktop.ini"
    }

    private static func mtimeMs(_ url: URL) -> Double {
        let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date(timeIntervalSince1970: 0)
        return (date.timeIntervalSince1970 * 1000).rounded()
    }

    // MARK: - Folder classification

    /// "vault" (has .workbench/vault.json or text.md files), "empty", or "other"
    func classify(_ dir: URL) -> String {
        let fm = FileManager.default
        if fm.fileExists(atPath: dir.appendingPathComponent(VaultManager.metaDirName).appendingPathComponent("vault.json").path) {
            return "vault"
        }
        var count = 0
        var found = false
        func walk(_ d: URL, _ depth: Int) {
            guard !found, count <= 400,
                  let kids = try? fm.contentsOfDirectory(at: d, includingPropertiesForKeys: [.isDirectoryKey], options: []) else { return }
            for k in kids {
                if found || count > 400 { return }
                let name = k.lastPathComponent
                if name == ".DS_Store" { continue }
                count += 1
                let isDir = (try? k.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
                if !isDir && name == VaultManager.textFileName && depth >= 2 { found = true; return }
                if isDir && depth < 5 && !VaultManager.isHiddenName(name) { walk(k, depth + 1) }
            }
        }
        walk(dir, 0)
        if found { return "vault" }
        return count == 0 ? "empty" : "other"
    }

    // MARK: - Activate / deactivate

    func approve(_ url: URL) {
        lock.lock()
        approvedPaths.insert(url.standardizedFileURL.path)
        lock.unlock()
    }

    func activate(path: String, createSubfolder: Bool, adoptSourceRoot: Bool) throws -> [String: Any] {
        let std = URL(fileURLWithPath: (path as NSString).expandingTildeInPath, isDirectory: true).standardizedFileURL
        lock.lock()
        let allowed = approvedPaths.contains(std.path) || (vaultPath.map { URL(fileURLWithPath: $0).standardizedFileURL.path } == std.path)
        lock.unlock()
        guard allowed else { throw VaultError.notApproved }

        var target = std
        let fm = FileManager.default
        if createSubfolder {
            var name = "Classical Japanese Workbench Vault"
            var n = 2
            while fm.fileExists(atPath: std.appendingPathComponent(name).path) {
                name = "Classical Japanese Workbench Vault (\(n))"
                n += 1
            }
            target = std.appendingPathComponent(name, isDirectory: true)
        }
        try fm.createDirectory(at: target, withIntermediateDirectories: true)

        lock.lock()
        vaultPath = target.path
        active = true
        pendingJSON = nil
        approvedPaths.insert(target.path)
        saveConfigLocked()
        lock.unlock()

        if adoptSourceRoot { adoptAsSourceRoot() }
        return infoPayload()
    }

    /// Attachments are read from / imported into the vault folder from now on.
    func adoptAsSourceRoot() {
        guard let root = activeRootURL else { return }
        _ = SourceLibraryManager.shared.setCustomRootDirectory(root.path)
        SourceLibraryManager.shared.clearRenderCache()
    }

    /// Stop using the vault. The library stays in the app's own storage; attachments keep being read from the vault folder.
    func deactivate() -> [String: Any] {
        lock.lock()
        active = false
        pendingJSON = nil
        saveConfigLocked()
        lock.unlock()
        return infoPayload()
    }

    func setPending(_ json: String?) {
        lock.lock()
        let clean = (json ?? "").isEmpty ? nil : json
        if clean != pendingJSON {
            pendingJSON = clean
            saveConfigLocked()
        }
        lock.unlock()
    }

    // MARK: - File operations (vault-relative paths)

    /// Walks Libraries / Folders / Texts. Inside a text folder only `text.md` is reported (attachments are not walked).
    /// Entries: { p: path, k: "d" | "f", m: mtime ms, t?: text (text.md and loose .md files, when withText) }
    func walk(withText: Bool) throws -> [[String: Any]] {
        let root = try resolve("")
        let fm = FileManager.default
        var out: [[String: Any]] = []
        let keys: [URLResourceKey] = [.isDirectoryKey, .contentModificationDateKey]

        func loadText(_ url: URL) -> String {
            guard let data = try? Data(contentsOf: url) else { return "" }
            return String(decoding: data, as: UTF8.self)
        }

        func visit(_ dir: URL, _ rel: String, _ depth: Int) {
            guard depth < 32,
                  let kids = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys, options: []) else { return }
            if depth >= 2 {
                let textURL = dir.appendingPathComponent(VaultManager.textFileName)
                var isDir: ObjCBool = false
                if fm.fileExists(atPath: textURL.path, isDirectory: &isDir), !isDir.boolValue {
                    var e: [String: Any] = ["p": rel + "/" + VaultManager.textFileName, "k": "f", "m": VaultManager.mtimeMs(textURL)]
                    if withText { e["t"] = loadText(textURL) }
                    out.append(e)
                    return
                }
            }
            let sorted = kids.sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
            for k in sorted {
                let name = k.lastPathComponent
                if VaultManager.isHiddenName(name) { continue }
                let isDir = (try? k.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
                let p = rel.isEmpty ? name : rel + "/" + name
                if isDir {
                    out.append(["p": p, "k": "d", "m": 0])
                    visit(k, p, depth + 1)
                } else if depth >= 1 && k.pathExtension.lowercased() == "md" {
                    var e: [String: Any] = ["p": p, "k": "f", "m": VaultManager.mtimeMs(k)]
                    if withText { e["t"] = loadText(k) }
                    out.append(e)
                }
            }
        }
        visit(root, "", 0)
        return out
    }

    func readText(_ rel: String) throws -> String? {
        let url = try resolve(rel)
        guard let data = try? Data(contentsOf: url) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    func writeText(_ rel: String, _ text: String) throws -> Double {
        let url = try resolve(rel)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: url, options: .atomic)
        return VaultManager.mtimeMs(url)
    }

    func mkdir(_ rel: String) throws {
        let url = try resolve(rel)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    }

    func exists(_ rel: String) throws -> Bool {
        let url = try resolve(rel)
        return FileManager.default.fileExists(atPath: url.path)
    }

    /// Moves a file or folder inside the vault. Returns the moved item's mtime.
    func move(_ from: String, _ to: String) throws -> Double {
        let src = try resolve(from)
        let dst = try resolve(to)
        let fm = FileManager.default
        guard fm.fileExists(atPath: src.path) else { throw VaultError.missing(from) }
        if src.path == dst.path { return VaultManager.mtimeMs(dst) }
        let caseOnlyRename = src.path.lowercased() == dst.path.lowercased()
        if fm.fileExists(atPath: dst.path) && !caseOnlyRename { throw VaultError.exists(to) }
        try fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
        if caseOnlyRename {
            // Case-insensitive volumes: rename through a temporary name
            let tmp = src.deletingLastPathComponent().appendingPathComponent(".cjw-rename-\(UUID().uuidString)")
            try fm.moveItem(at: src, to: tmp)
            try fm.moveItem(at: tmp, to: dst)
        } else {
            try fm.moveItem(at: src, to: dst)
        }
        SourceLibraryManager.shared.clearRenderCache()
        return VaultManager.mtimeMs(dst)
    }

    /// Removes a folder only when it is empty (ignoring .DS_Store). Returns whether it was removed.
    func removeIfEmpty(_ rel: String) throws -> Bool {
        let url = try resolve(rel)
        let fm = FileManager.default
        guard let root = activeRootURL, url.path != root.path else { return false }
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: url.path, isDirectory: &isDir), isDir.boolValue else { return false }
        let contents = (try? fm.contentsOfDirectory(atPath: url.path)) ?? ["?"]
        guard contents.allSatisfy({ $0 == ".DS_Store" }) else { return false }
        try fm.removeItem(at: url)
        return true
    }

    /// Copies an attachment from the current attachments root (before the vault becomes the root) into the vault.
    func copyFromSources(_ fromSourceRel: String, _ to: String) throws -> Bool {
        guard let src = SourceLibraryManager.shared.resolveSafeURL(forRelativePath: fromSourceRel),
              FileManager.default.fileExists(atPath: src.path) else { return false }
        let dst = try resolve(to)
        let fm = FileManager.default
        if fm.fileExists(atPath: dst.path) { throw VaultError.exists(to) }
        try fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.copyItem(at: src, to: dst)
        return true
    }

    func reveal(_ rel: String) {
        guard let url = try? resolve(rel) else { return }
        if FileManager.default.fileExists(atPath: url.path) {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        }
    }

    // MARK: - Bridge

    /// Handles every `vault…` action from the web view.
    func handle(
        action: String,
        body: [String: Any],
        presentingWindow: NSWindow?,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        let str = { (key: String) -> String in (body[key] as? String) ?? "" }
        let reply = { (value: Any?, error: Error?) in
            DispatchQueue.main.async {
                if let error = error {
                    replyHandler(nil, error.localizedDescription)
                } else {
                    replyHandler(value, nil)
                }
            }
        }
        let run = { [weak self] (work: @escaping (VaultManager) throws -> Any) in
            self?.queue.async {
                guard let self = self else { return }
                do {
                    let value = try work(self)
                    reply(value, nil)
                } catch {
                    reply(nil, error)
                }
            }
        }

        switch action {
        case "vaultGetInfo":
            replyHandler(infoPayload(), nil)

        case "vaultChooseFolder":
            let panel = NSOpenPanel()
            panel.title = "Choose a Folder for Your Library Vault"
            panel.message = "Choose an empty folder to create a vault from your current library, or an existing vault to open it."
            panel.prompt = "Choose"
            panel.canChooseFiles = false
            panel.canChooseDirectories = true
            panel.canCreateDirectories = true
            panel.allowsMultipleSelection = false
            if let cur = infoPayload()["path"] as? String, !cur.isEmpty {
                panel.directoryURL = URL(fileURLWithPath: cur).deletingLastPathComponent()
            } else {
                panel.directoryURL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            }
            let finish: (NSApplication.ModalResponse) -> Void = { [weak self] response in
                guard let self = self, response == .OK, let url = panel.url else {
                    replyHandler(["cancelled": true], nil)
                    return
                }
                let std = url.standardizedFileURL
                self.approve(std)
                self.queue.async {
                    let kind = self.classify(std)
                    reply(["path": std.path, "name": std.lastPathComponent, "kind": kind], nil)
                }
            }
            if let win = presentingWindow, win.isVisible {
                panel.beginSheetModal(for: win, completionHandler: finish)
            } else {
                finish(panel.runModal())
            }

        case "vaultActivate":
            let path = str("path")
            let createSub = (body["createSubfolder"] as? Bool) ?? false
            let adopt = (body["adoptSourceRoot"] as? Bool) ?? true
            run { vm in
                return try vm.activate(path: path, createSubfolder: createSub, adoptSourceRoot: adopt)
            }

        case "vaultAdoptSourceRoot":
            run { vm in
                vm.adoptAsSourceRoot()
                return SourceLibraryManager.shared.getLibraryInfoPayload()
            }

        case "vaultDeactivate":
            run { vm in
                return vm.deactivate()
            }

        case "vaultSetPending":
            let json = body["json"] as? String
            run { vm in
                vm.setPending(json)
                return ["ok": true]
            }

        case "vaultWalk":
            let withText = (body["withText"] as? Bool) ?? false
            run { vm in
                let entries = try vm.walk(withText: withText)
                return ["entries": entries]
            }

        case "vaultReadText":
            let path = str("path")
            run { vm in
                if let t = try vm.readText(path) { return ["text": t] }
                return ["missing": true]
            }

        case "vaultWriteText":
            let path = str("path")
            let text = str("text")
            run { vm in
                let m = try vm.writeText(path, text)
                return ["mtime": m]
            }

        case "vaultMkdir":
            let path = str("path")
            run { vm in
                try vm.mkdir(path)
                return ["ok": true]
            }

        case "vaultExists":
            let path = str("path")
            run { vm in
                let e = try vm.exists(path)
                return ["exists": e]
            }

        case "vaultMove":
            let from = str("from")
            let to = str("to")
            run { vm in
                let m = try vm.move(from, to)
                return ["mtime": m]
            }

        case "vaultRemoveIfEmpty":
            let path = str("path")
            run { vm in
                let r = try vm.removeIfEmpty(path)
                return ["removed": r]
            }

        case "vaultCopyFromSources":
            let from = str("from")
            let to = str("to")
            run { vm in
                let ok = try vm.copyFromSources(from, to)
                return ["ok": ok]
            }

        case "vaultReveal":
            let path = str("path")
            DispatchQueue.main.async { [weak self] in
                self?.reveal(path)
                replyHandler(["ok": true], nil)
            }

        default:
            replyHandler(nil, "Unknown vault action: \(action)")
        }
    }
}
