import Foundation

/// Manages local read-only MDict (`.mdx` / `.mdd`) dictionaries for Classical Japanese Workbench.
/// Never modifies files in user-linked dictionary folders.
final class DictionaryManager {
    static let shared = DictionaryManager()

    struct DictionaryConfig: Codable {
        var folders: [String]
        var disabledIds: [String]
        var orderIds: [String]
    }

    final class LoadedDictionary {
        let id: String
        let displayName: String
        let folderURL: URL
        let mdxURL: URL
        let reader: MDictReader
        let mddReaders: [MDictReader]
        let cssFiles: [String]
        let iconFile: String?

        init(
            id: String,
            displayName: String,
            folderURL: URL,
            mdxURL: URL,
            reader: MDictReader,
            mddReaders: [MDictReader],
            cssFiles: [String],
            iconFile: String?
        ) {
            self.id = id
            self.displayName = displayName
            self.folderURL = folderURL
            self.mdxURL = mdxURL
            self.reader = reader
            self.mddReaders = mddReaders
            self.cssFiles = cssFiles
            self.iconFile = iconFile
        }
    }

    private let lock = NSRecursiveLock()
    private let configURL: URL
    private let localCopiesURL: URL
    private var config: DictionaryConfig
    private var dictionaries: [LoadedDictionary] = []
    private var dictById: [String: LoadedDictionary] = [:]

    private init() {
        let base = StorageManager.shared.baseDirectoryURL
        self.configURL = base.appendingPathComponent("dictionary_config.json")
        self.localCopiesURL = base.appendingPathComponent("Dictionaries", isDirectory: true)
        try? FileManager.default.createDirectory(at: localCopiesURL, withIntermediateDirectories: true)

        if let data = try? Data(contentsOf: configURL),
           let decoded = try? JSONDecoder().decode(DictionaryConfig.self, from: data) {
            self.config = decoded
        } else {
            var defaultFolders: [String] = []
            // Auto-discover user's iCloud Dictionaries folder (strictly read-only) if present
            let icloudDicts = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs/Dictionaries")
            if FileManager.default.fileExists(atPath: icloudDicts.path) {
                defaultFolders.append(icloudDicts.path)
            }
            if let envDir = ProcessInfo.processInfo.environment["CJW_DICT_DIR"], !envDir.isEmpty,
               FileManager.default.fileExists(atPath: envDir) {
                defaultFolders = [envDir]
            }
            self.config = DictionaryConfig(folders: defaultFolders, disabledIds: [], orderIds: [])
            saveConfigLocked()
        }

        reloadAllDictionaries()
    }

    // MARK: - Discovery & Configuration

    func reloadAllDictionaries() {
        lock.lock()
        defer { lock.unlock() }

        var searchRoots: [URL] = [localCopiesURL]
        for path in config.folders {
            let u = URL(fileURLWithPath: path, isDirectory: true)
            if FileManager.default.fileExists(atPath: u.path) {
                searchRoots.append(u)
            }
        }

        var foundMDX: [URL] = []
        var seenPaths = Set<String>()
        let fm = FileManager.default

        for root in searchRoots {
            guard let enumerator = fm.enumerator(
                at: root,
                includingPropertiesForKeys: [.isRegularFileKey],
                options: [.skipsHiddenFiles, .skipsPackageDescendants]
            ) else { continue }

            for case let fileURL as URL in enumerator {
                if fileURL.pathExtension.lowercased() == "mdx" {
                    let std = fileURL.standardizedFileURL.path
                    if !seenPaths.contains(std) {
                        seenPaths.insert(std)
                        foundMDX.append(fileURL)
                    }
                }
            }
        }

        var loaded: [LoadedDictionary] = []
        var byId: [String: LoadedDictionary] = [:]

        for mdxURL in foundMDX {
            guard let reader = try? MDictReader(fileURL: mdxURL) else { continue }
            let folderURL = mdxURL.deletingLastPathComponent()
            let stem = mdxURL.deletingPathExtension().lastPathComponent
            let id = makeStableId(for: mdxURL)

            // Pair sibling .mdd files (<stem>.mdd, <stem>.1.mdd, <stem>.2.mdd, ...)
            let siblings = (try? fm.contentsOfDirectory(at: folderURL, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])) ?? []
            var mddURLs: [URL] = []
            var cssFiles: [String] = []
            var iconFile: String?

            let mdxInSameFolderCount = siblings.filter { $0.pathExtension.lowercased() == "mdx" }.count

            for sib in siblings.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
                let ext = sib.pathExtension.lowercased()
                let name = sib.lastPathComponent
                if ext == "mdd" {
                    let base = sib.deletingPathExtension().lastPathComponent
                    if base == stem
                        || base.hasPrefix(stem + ".")
                        || base.hasPrefix(stem + "-")
                        || base.hasPrefix(stem + "_")
                        || base.hasPrefix(stem + " ")
                        || base.hasPrefix(stem + "(")
                        || mdxInSameFolderCount == 1 {
                        mddURLs.append(sib)
                    }
                } else if ext == "css" && mdxInSameFolderCount == 1 {
                    cssFiles.append(name)
                } else if (ext == "png" || ext == "jpg" || ext == "jpeg") && iconFile == nil {
                    let base = sib.deletingPathExtension().lastPathComponent
                    if base == stem || (mdxInSameFolderCount == 1 && !name.contains("介绍")) {
                        iconFile = name
                    }
                }
            }

            let mddReaders = mddURLs.compactMap { try? MDictReader(fileURL: $0) }
            let displayName = cleanDisplayName(mdxURL: mdxURL, headerTitle: reader.title, singleInFolder: mdxInSameFolderCount == 1)

            let dict = LoadedDictionary(
                id: id,
                displayName: displayName,
                folderURL: folderURL,
                mdxURL: mdxURL,
                reader: reader,
                mddReaders: mddReaders,
                cssFiles: cssFiles,
                iconFile: iconFile
            )
            loaded.append(dict)
            byId[id] = dict
        }

        // Apply saved ordering, prioritizing major Classical Japanese dictionaries by default
        let defaultPriority: [String] = [
            "日本国語大辞典",
            "広辞苑",
            "大辞林",
            "大辞泉",
            "漢検漢字辞典",
            "国語辞典",
            "新和英",
            "日本語表現活用",
            "日本語口語表現",
            "類語辞典",
            "人名地名",
            "日中辞典",
            "ウィズダム"
        ]

        loaded.sort { a, b in
            let ia = config.orderIds.firstIndex(of: a.id)
            let ib = config.orderIds.firstIndex(of: b.id)
            if let ia = ia, let ib = ib { return ia < ib }
            if ia != nil { return true }
            if ib != nil { return false }

            let pa = defaultPriority.firstIndex(where: { a.displayName.contains($0) }) ?? 999
            let pb = defaultPriority.firstIndex(where: { b.displayName.contains($0) }) ?? 999
            if pa != pb { return pa < pb }
            return a.displayName < b.displayName
        }

        self.dictionaries = loaded
        self.dictById = byId
    }

    func addFolderPath(_ path: String) {
        lock.lock()
        if !config.folders.contains(path) {
            config.folders.append(path)
            saveConfigLocked()
        }
        lock.unlock()
        reloadAllDictionaries()
    }

    func removeFolderPath(_ path: String) {
        lock.lock()
        config.folders.removeAll { $0 == path }
        saveConfigLocked()
        lock.unlock()
        reloadAllDictionaries()
    }

    func setDictionaryEnabled(id: String, enabled: Bool) {
        lock.lock()
        if enabled {
            config.disabledIds.removeAll { $0 == id }
        } else if !config.disabledIds.contains(id) {
            config.disabledIds.append(id)
        }
        saveConfigLocked()
        lock.unlock()
    }

    func moveDictionary(id: String, direction: Int) {
        lock.lock()
        defer { lock.unlock() }
        var order = dictionaries.map { $0.id }
        guard let idx = order.firstIndex(of: id) else { return }
        let target = idx + direction
        guard target >= 0 && target < order.count else { return }
        order.swapAt(idx, target)
        applyOrderLocked(order)
    }

    /// Saves a whole new priority order (drag and drop). Dictionaries missing from `ids` keep their relative order at the end.
    func reorderDictionaries(ids: [String]) {
        lock.lock()
        defer { lock.unlock() }
        let loaded = dictionaries.map { $0.id }
        var seen = Set<String>()
        var order = ids.filter { loaded.contains($0) && seen.insert($0).inserted }
        order += loaded.filter { !seen.contains($0) }
        applyOrderLocked(order)
    }

    /// `order` must hold every loaded id once. Re-sorts in memory, so the dictionary files aren't read again.
    private func applyOrderLocked(_ order: [String]) {
        dictionaries = order.compactMap { dictById[$0] }
        // Remember the place of dictionaries whose folder is missing right now (e.g. on an unplugged disk)
        config.orderIds = order + config.orderIds.filter { !order.contains($0) }
        saveConfigLocked()
    }

    func getDictionaryListPayload() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        let items: [[String: Any]] = dictionaries.map { d in
            [
                "id": d.id,
                "name": d.displayName,
                "entries": d.reader.totalEntries,
                "enabled": !config.disabledIds.contains(d.id),
                "hasMdd": !d.mddReaders.isEmpty,
                "hasCss": !d.cssFiles.isEmpty,
                "iconUrl": d.iconFile != nil ? "dict://\(d.id)/\(encodePathComponent(d.iconFile!))" : "",
                "path": d.mdxURL.path
            ]
        }
        return [
            "dictionaries": items,
            "folders": config.folders
        ]
    }

    // MARK: - Classical Japanese Query Normalization & Lookup

    static func cleanQuery(_ raw: String) -> String {
        var s = raw
        // Strip [[kun|alt]] -> kun and {{var|note}} -> var
        if let reKun = try? NSRegularExpression(pattern: #"\[\[([^|\]]+)(?:\|[^\]]*)?\]\]"#) {
            s = reKun.stringByReplacingMatches(in: s, range: NSRange(location: 0, length: (s as NSString).length), withTemplate: "$1")
        }
        if let reVar = try? NSRegularExpression(pattern: #"\{\{([^|}]+)(?:\|[^}]*)?\}\}"#) {
            s = reVar.stringByReplacingMatches(in: s, range: NSRange(location: 0, length: (s as NSString).length), withTemplate: "$1")
        }
        // Strip inline furigana: 漢字(かんじ) or 漢字（かんじ）
        if let reFuri = try? NSRegularExpression(pattern: #"[（(][ぁ-んァ-ヶー・]+[）)]"#) {
            s = reFuri.stringByReplacingMatches(in: s, range: NSRange(location: 0, length: (s as NSString).length), withTemplate: "")
        }
        let trimChars = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "。、・「」『』（）()［］[]【】〈〉《》.,;:!?\"'"))
        s = s.trimmingCharacters(in: trimChars)
        return s
    }

    func lookup(query rawQuery: String, onlyDictId: String? = nil) -> [String: Any] {
        let cleaned = Self.cleanQuery(rawQuery)
        guard !cleaned.isEmpty else {
            return ["query": "", "results": []]
        }

        lock.lock()
        let activeDicts: [LoadedDictionary]
        if let onlyId = onlyDictId, !onlyId.isEmpty, let single = dictById[onlyId] {
            activeDicts = [single]
        } else {
            activeDicts = dictionaries.filter { !config.disabledIds.contains($0.id) }
        }
        lock.unlock()

        let candidates = KanjiNormalizer.lookupCandidates(for: cleaned)
        var results: [[String: Any]] = []
        for dict in activeDicts {
            var matchedHits: [(headword: String, html: String)] = []
            var usedCandidate = cleaned
            for cand in candidates {
                let hits = dict.reader.lookupExact(cand)
                if !hits.isEmpty {
                    matchedHits = hits
                    usedCandidate = cand
                    break
                }
            }
            if !matchedHits.isEmpty {
                let entriesPayload: [[String: Any]] = matchedHits.map { hit in
                    [
                        "headword": hit.headword,
                        "html": wrapEntryHTML(hit.html, dict: dict)
                    ]
                }
                var dictPayload: [String: Any] = [
                    "dictId": dict.id,
                    "dictName": dict.displayName,
                    "iconUrl": dict.iconFile != nil ? "dict://\(dict.id)/\(encodePathComponent(dict.iconFile!))" : "",
                    "entries": entriesPayload
                ]
                if usedCandidate != cleaned {
                    dictPayload["matchedQuery"] = usedCandidate
                }
                results.append(dictPayload)
            }
        }

        return [
            "query": cleaned,
            "results": results
        ]
    }

    func suggest(prefix rawPrefix: String, limit: Int = 18) -> [String] {
        let cleaned = Self.cleanQuery(rawPrefix)
        guard !cleaned.isEmpty else { return [] }

        lock.lock()
        let activeDicts = dictionaries.filter { !config.disabledIds.contains($0.id) }
        lock.unlock()

        let candidates = KanjiNormalizer.lookupCandidates(for: cleaned)
        var merged: [String] = []
        var seen = Set<String>()
        for cand in candidates {
            for dict in activeDicts {
                let sugs = dict.reader.suggest(cand, limit: limit)
                for s in sugs {
                    if !seen.contains(s) {
                        seen.insert(s)
                        merged.append(s)
                        if merged.count >= limit { return merged }
                    }
                }
            }
            if merged.count >= limit { break }
        }
        return merged
    }

    // MARK: - Asset Resolution for `dict://<dictId>/<path>`

    func resolveAsset(dictId: String, relativePath: String) -> (data: Data, mimeType: String)? {
        lock.lock()
        let dict = dictById[dictId]
        lock.unlock()
        guard let dict = dict else { return nil }

        let decodedPath = relativePath.removingPercentEncoding ?? relativePath
        let cleanRel = decodedPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !cleanRel.isEmpty, !cleanRel.contains("..") else { return nil }

        let mime = Self.mimeType(forPath: cleanRel)

        // 1. Check sibling file in dictionary's folder (e.g. gcy.css, nikkoku.css, icon.png)
        let localURL = dict.folderURL.appendingPathComponent(cleanRel)
        if FileManager.default.fileExists(atPath: localURL.path),
           let data = try? Data(contentsOf: localURL) {
            return (data, mime)
        }

        // 2. Check attached .mdd archives (e.g. gaiji images, embedded css/audio/fonts)
        for mdd in dict.mddReaders {
            if let data = mdd.readResource(cleanRel) {
                return (data, mime)
            }
        }

        return nil
    }

    // MARK: - HTML Wrapping & CSS Isolation

    private func wrapEntryHTML(_ rawHTML: String, dict: LoadedDictionary) -> String {
        let baseURL = "dict://\(dict.id)/"

        // Rewrite relative src="..." and href="..." (excluding http/https/data/entry/sound/mailto/#)
        var body = rawHTML
        body = rewriteAttribute(in: body, attr: "src", baseURL: baseURL)
        body = rewriteAttribute(in: body, attr: "href", baseURL: baseURL)

        var cssLinks = ""
        for css in dict.cssFiles {
            if !body.contains(css) {
                cssLinks += "<link rel=\"stylesheet\" href=\"\(baseURL)\(encodePathComponent(css))\">\n"
            }
        }

        return """
        <!DOCTYPE html>
        <html lang="ja">
        <head>
        <meta charset="UTF-8">
        <base href="\(baseURL)">
        \(cssLinks)
        <style>
          html, body {
            margin: 0;
            padding: 10px 12px 18px 12px;
            background: #fbf8f1;
            color: #1d1c19;
            font-family: "Hiragino Mincho ProN", "YuMincho", "Hiragino Sans", -apple-system, serif;
            font-size: 14px;
            line-height: 1.72;
            word-break: break-word;
            overflow-wrap: anywhere;
          }
          img { max-width: 100%; height: auto; vertical-align: middle; }
          a { color: #2b4c7e; text-decoration: none; }
          a:hover { text-decoration: underline; }
        </style>
        </head>
        <body>
        \(body)
        <script>
        document.addEventListener('click', function(ev) {
          var a = ev.target && ev.target.closest ? ev.target.closest('a') : null;
          if (!a) return;
          var href = a.getAttribute('href') || '';
          if (href.indexOf('entry://') === 0) {
            ev.preventDefault();
            var target = decodeURIComponent(href.slice(8)).replace(/^#/, '');
            if (window.parent && window.parent !== window) {
              window.parent.postMessage({ type: 'dict-entry-jump', word: target, dictId: '\(dict.id)' }, '*');
            }
          } else if (href.indexOf('http://') === 0 || href.indexOf('https://') === 0) {
            ev.preventDefault();
          }
        });
        </script>
        </body>
        </html>
        """
    }

    private func rewriteAttribute(in html: String, attr: String, baseURL: String) -> String {
        let pattern = #"\b"# + attr + #"\s*=\s*(["'])([^"']+)\1"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
            return html
        }
        let ns = html as NSString
        let matches = regex.matches(in: html, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return html }

        var result = html
        for m in matches.reversed() {
            let quote = ns.substring(with: m.range(at: 1))
            let val = ns.substring(with: m.range(at: 2)).trimmingCharacters(in: .whitespaces)
            let low = val.lowercased()
            if low.isEmpty || low.hasPrefix("#") || low.hasPrefix("http://") || low.hasPrefix("https://")
                || low.hasPrefix("data:") || low.hasPrefix("entry://") || low.hasPrefix("sound://")
                || low.hasPrefix("javascript:") || low.hasPrefix("dict://") {
                continue
            }
            let strippedFile = val.replacingOccurrences(of: "^file:///*", with: "", options: [.regularExpression, .caseInsensitive])
            let normalized = strippedFile.replacingOccurrences(of: "\\", with: "/").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let encoded = normalized.split(separator: "/").map { encodePathComponent(String($0)) }.joined(separator: "/")
            let replacement = "\(attr)=\(quote)\(baseURL)\(encoded)\(quote)"
            if let r = Range(m.range, in: result) {
                result.replaceSubrange(r, with: replacement)
            }
        }
        return result
    }

    // MARK: - Helpers

    private func saveConfigLocked() {
        if let data = try? JSONEncoder().encode(config) {
            try? data.write(to: configURL, options: .atomic)
        }
    }

    private func makeStableId(for url: URL) -> String {
        // Deterministic alphanumeric ID safe for URL host in dict://<id>/
        let path = url.standardizedFileURL.path
        var hash: UInt64 = 14695981039346656037
        for b in path.utf8 {
            hash ^= UInt64(b)
            hash &*= 1099511628211
        }
        return String(format: "d%016llx", hash)
    }

    private func cleanDisplayName(mdxURL: URL, headerTitle: String, singleInFolder: Bool) -> String {
        let trimmed = headerTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty && !trimmed.contains("No HTML code allowed") {
            return trimmed
        }
        if singleInFolder {
            let folderName = mdxURL.deletingLastPathComponent().lastPathComponent
            if !folderName.isEmpty && folderName != "Dictionaries" {
                return folderName
            }
        }
        return mdxURL.deletingPathExtension().lastPathComponent
    }

    private func encodePathComponent(_ str: String) -> String {
        str.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? str
    }

    private static func mimeType(forPath path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "css": return "text/css; charset=utf-8"
        case "js": return "application/javascript; charset=utf-8"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "svg": return "image/svg+xml"
        case "webp": return "image/webp"
        case "tif", "tiff": return "image/tiff"
        case "bmp": return "image/bmp"
        case "mp3": return "audio/mpeg"
        case "wav": return "audio/wav"
        case "spx": return "audio/ogg"
        case "ttf": return "font/ttf"
        case "otf": return "font/otf"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}
