import Foundation

/// Thread-safe local single-user persistence for Classical Japanese Workbench.
/// Stores all texts, annotations, UI preferences, and rolling daily backups
/// locally on disk under `~/Library/Application Support/ClassicalJapaneseWorkbench/`.
final class StorageManager {
    static let shared = StorageManager()

    let baseDirectoryURL: URL
    let backupsDirectoryURL: URL
    let stateFileURL: URL
    let preferencesFileURL: URL

    private let ioQueue = DispatchQueue(label: "edu.berkeley.local.ClassicalJapaneseWorkbench.storage", qos: .userInitiated)
    private var lastAutoBackupDay: String = ""

    private init() {
        let fm = FileManager.default
        if let customDir = ProcessInfo.processInfo.environment["CJW_DATA_DIR"], !customDir.isEmpty {
            baseDirectoryURL = URL(fileURLWithPath: customDir, isDirectory: true)
        } else if CommandLine.arguments.contains("--self-test") {
            baseDirectoryURL = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
                .appendingPathComponent("cjw_selftest_\(UUID().uuidString)", isDirectory: true)
        } else {
            let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support", isDirectory: true)
            baseDirectoryURL = appSupport.appendingPathComponent("ClassicalJapaneseWorkbench", isDirectory: true)
        }

        backupsDirectoryURL = baseDirectoryURL.appendingPathComponent("Backups", isDirectory: true)
        stateFileURL = baseDirectoryURL.appendingPathComponent("workbench_state.json")
        preferencesFileURL = baseDirectoryURL.appendingPathComponent("preferences.json")

        ensureDirectories()
    }

    private func ensureDirectories() {
        let fm = FileManager.default
        try? fm.createDirectory(at: baseDirectoryURL, withIntermediateDirectories: true)
        try? fm.createDirectory(at: backupsDirectoryURL, withIntermediateDirectories: true)
    }

    func loadBootPayload() -> [String: Any] {
        ioQueue.sync {
            ensureDirectories()
            let exists = FileManager.default.fileExists(atPath: stateFileURL.path)
            let stateJson = (try? String(contentsOf: stateFileURL, encoding: .utf8)) ?? ""
            let prefsJson = (try? String(contentsOf: preferencesFileURL, encoding: .utf8)) ?? ""
            return [
                "stateFileExists": exists,
                "stateJson": stateJson,
                "prefsJson": prefsJson,
                "dataDirectory": baseDirectoryURL.path
            ]
        }
    }

    func backupCorruptStateFile() -> String? {
        ioQueue.sync {
            ensureDirectories()
            let fm = FileManager.default
            guard fm.fileExists(atPath: stateFileURL.path) else { return nil }
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "yyyyMMdd-HHmmss"
            let name = "workbench_state.corrupt-\(formatter.string(from: Date())).json"
            let dest = baseDirectoryURL.appendingPathComponent(name)
            do {
                try fm.copyItem(at: stateFileURL, to: dest)
                return name
            } catch {
                return nil
            }
        }
    }

    func writePreImportSnapshot() -> String? {
        ioQueue.sync {
            ensureDirectories()
            let fm = FileManager.default
            guard fm.fileExists(atPath: stateFileURL.path) else { return nil }
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "yyyyMMdd-HHmmss"
            let name = "pre_import_\(formatter.string(from: Date())).json"
            let dest = backupsDirectoryURL.appendingPathComponent(name)
            do {
                try fm.copyItem(at: stateFileURL, to: dest)
                return name
            } catch {
                return nil
            }
        }
    }

    func saveStateJson(_ jsonString: String, completion: ((Error?) -> Void)? = nil) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            self.ensureDirectories()
            do {
                guard let data = jsonString.data(using: .utf8) else {
                    throw NSError(domain: "StorageManager", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid UTF-8 state payload"])
                }
                try data.write(to: self.stateFileURL, options: .atomic)
                self.writeDailyAutoBackupIfNeeded(data: data)
                completion?(nil)
            } catch {
                completion?(error)
            }
        }
    }



    func savePreferencesJson(_ jsonString: String, completion: ((Error?) -> Void)? = nil) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            self.ensureDirectories()
            do {
                guard let data = jsonString.data(using: .utf8) else {
                    throw NSError(domain: "StorageManager", code: 3, userInfo: [NSLocalizedDescriptionKey: "Invalid UTF-8 preferences payload"])
                }
                try data.write(to: self.preferencesFileURL, options: .atomic)
                completion?(nil)
            } catch {
                completion?(error)
            }
        }
    }

    func flushPendingWrites() {
        ioQueue.sync { }
    }

    private func writeDailyAutoBackupIfNeeded(data: Data) {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        let today = formatter.string(from: Date())

        let backupURL = backupsDirectoryURL.appendingPathComponent("auto_backup_\(today).json")
        if lastAutoBackupDay == today && FileManager.default.fileExists(atPath: backupURL.path) {
            // Update today's snapshot at most once every 5 minutes to avoid excessive writes
            if let attrs = try? FileManager.default.attributesOfItem(atPath: backupURL.path),
               let modDate = attrs[.modificationDate] as? Date,
               Date().timeIntervalSince(modDate) < 300 {
                return
            }
        }

        try? data.write(to: backupURL, options: .atomic)
        lastAutoBackupDay = today
        pruneOldBackups(keepCount: 15)
    }

    private func pruneOldBackups(keepCount: Int) {
        let fm = FileManager.default
        guard let urls = try? fm.contentsOfDirectory(
            at: backupsDirectoryURL,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else { return }

        let jsonBackups = urls.filter { $0.pathExtension.lowercased() == "json" }
        guard jsonBackups.count > keepCount else { return }

        let sorted = jsonBackups.sorted { a, b in
            let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return da > db
        }

        for oldURL in sorted.dropFirst(keepCount) {
            try? fm.removeItem(at: oldURL)
        }
    }
}
