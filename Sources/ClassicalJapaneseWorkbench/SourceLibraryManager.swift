import AppKit
import Foundation
import ImageIO
import PDFKit
import UniformTypeIdentifiers
import WebKit

/// Manages Finder-organized primary source witnesses (PDF editions & manuscript/woodblock image sets)
/// stored locally under `<Library Sources>/<Folder>/<Text Title>/` and serves crisp pages on demand via `source://`.
final class SourceLibraryManager {
    static let shared = SourceLibraryManager()

    private let ioLock = NSLock()
    private let renderCache = NSCache<NSString, NSData>()
    private let configFileURL: URL
    private var customRootPath: String?

    private static let supportedImageExts: Set<String> = [
        "jpg", "jpeg", "png", "webp", "gif", "tif", "tiff", "bmp", "heic"
    ]

    private init() {
        configFileURL = StorageManager.shared.baseDirectoryURL.appendingPathComponent("source_library_config.json")
        renderCache.countLimit = 24
        renderCache.totalCostLimit = 96 * 1024 * 1024 // 96 MB LRU cache for instant page flipping
        loadConfig()
        ensureRootDirectory()
    }

    // MARK: - Root Directory Resolution (Finder-Visible Default)

    private func loadConfig() {
        guard let data = try? Data(contentsOf: configFileURL),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let path = obj["customRootPath"] as? String,
              !path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            customRootPath = nil
            return
        }
        customRootPath = (path as NSString).expandingTildeInPath
    }

    private func saveConfig() {
        let payload: [String: Any] = ["customRootPath": customRootPath ?? ""]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted]) {
            try? data.write(to: configFileURL, options: .atomic)
        }
    }

    /// Default Finder-visible root folder:
    /// Prefers `<App Folder>/Library Sources` when running inside a user project directory
    /// (such as `~/Classical Japanese Workbench Local/Library Sources`),
    /// falling back to `~/Documents/Classical Japanese Workbench Sources` if installed in `/Applications`.
    var defaultRootDirectoryURL: URL {
        let fm = FileManager.default
        let bundleParent = Bundle.main.bundleURL.deletingLastPathComponent().standardizedFileURL
        let parentPath = bundleParent.path

        if Bundle.main.bundleURL.pathExtension == "app",
           !parentPath.hasPrefix("/Applications"),
           !parentPath.hasPrefix("/System"),
           !parentPath.hasPrefix("/Volumes"),
           !parentPath.hasPrefix("/private/var"),
           fm.isWritableFile(atPath: parentPath) {
            return bundleParent.appendingPathComponent("Library Sources", isDirectory: true)
        }

        let cwd = URL(fileURLWithPath: fm.currentDirectoryPath, isDirectory: true).standardizedFileURL
        if fm.fileExists(atPath: cwd.appendingPathComponent("Sources/ClassicalJapaneseWorkbench").path),
           fm.isWritableFile(atPath: cwd.path) {
            return cwd.appendingPathComponent("Library Sources", isDirectory: true)
        }

        let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? fm.homeDirectoryForCurrentUser.appendingPathComponent("Documents", isDirectory: true)
        return docs.appendingPathComponent("Classical Japanese Workbench Sources", isDirectory: true)
    }

    var rootDirectoryURL: URL {
        ioLock.lock()
        let custom = customRootPath
        ioLock.unlock()
        if let custom = custom, !custom.isEmpty {
            return URL(fileURLWithPath: custom, isDirectory: true).standardizedFileURL
        }
        return defaultRootDirectoryURL
    }

    func setCustomRootDirectory(_ path: String?) -> [String: Any] {
        ioLock.lock()
        let trimmed = (path ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        customRootPath = trimmed.isEmpty ? nil : (trimmed as NSString).expandingTildeInPath
        saveConfig()
        ioLock.unlock()
        ensureRootDirectory()
        return getLibraryInfoPayload()
    }

    func ensureRootDirectory() {
        try? FileManager.default.createDirectory(at: rootDirectoryURL, withIntermediateDirectories: true)
    }

    func getLibraryInfoPayload() -> [String: Any] {
        ensureRootDirectory()
        let root = rootDirectoryURL
        ioLock.lock()
        let isCustom = (customRootPath != nil && !(customRootPath?.isEmpty ?? true))
        ioLock.unlock()
        return [
            "rootPath": root.path,
            "defaultRootPath": defaultRootDirectoryURL.path,
            "isCustomRoot": isCustom
        ]
    }

    // MARK: - Safe Finder Folder & Filename Helpers

    static func sanitizePathComponent(_ raw: String, fallback: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return fallback }
        var cleaned = trimmed
            .replacingOccurrences(of: "/", with: "・")
            .replacingOccurrences(of: ":", with: " - ")
            .replacingOccurrences(of: "\0", with: "")
        while cleaned.hasPrefix(".") {
            cleaned.removeFirst()
        }
        cleaned = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.count > 120 {
            cleaned = String(cleaned.prefix(120)).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return cleaned.isEmpty ? fallback : cleaned
    }

    func docFolderRelativePath(docFolder: String, docTitle: String) -> String {
        let segments = docFolder
            .split(separator: "/")
            .map { Self.sanitizePathComponent(String($0), fallback: "") }
            .filter { !$0.isEmpty }
        let safeTitle = Self.sanitizePathComponent(docTitle, fallback: "Untitled Text")
        let all = segments + [safeTitle]
        return all.joined(separator: "/")
    }

    func resolveSafeURL(forRelativePath relPath: String) -> URL? {
        let cleanRel = relPath.trimmingCharacters(in: CharacterSet(charactersIn: "/ ").union(.whitespacesAndNewlines))
        guard !cleanRel.isEmpty else { return nil }
        let root = rootDirectoryURL.standardizedFileURL
        let candidate = root.appendingPathComponent(cleanRel).standardizedFileURL
        let rootPrefix = root.path.hasSuffix("/") ? root.path : (root.path + "/")
        guard candidate.path == root.path || candidate.path.hasPrefix(rootPrefix) else {
            return nil
        }
        return candidate
    }

    private func relativePath(fromRoot url: URL) -> String {
        let rootPath = rootDirectoryURL.standardizedFileURL.path
        let fullPath = url.standardizedFileURL.path
        let prefix = rootPath.hasSuffix("/") ? rootPath : (rootPath + "/")
        if fullPath.hasPrefix(prefix) {
            return String(fullPath.dropFirst(prefix.count))
        }
        return url.lastPathComponent
    }

    private func uniqueDestinationURL(in directory: URL, baseName: String, ext: String?) -> URL {
        let fm = FileManager.default
        let safeBase = Self.sanitizePathComponent(baseName, fallback: "Source")
        let cleanExt = (ext ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "."))
        var attempt = 1
        while true {
            let suffix = attempt == 1 ? "" : " (\(attempt))"
            let fileName = cleanExt.isEmpty ? "\(safeBase)\(suffix)" : "\(safeBase)\(suffix).\(cleanExt)"
            let candidate = directory.appendingPathComponent(fileName)
            if !fm.fileExists(atPath: candidate.path) {
                return candidate
            }
            attempt += 1
        }
    }

    // MARK: - Import / Copy PDF & Manuscript Images into Organized Finder Folder

    func importPDFSource(
        sourceURL: URL,
        docFolder: String,
        docTitle: String,
        preferredWitnessTitle: String? = nil
    ) throws -> [String: Any] {
        let fm = FileManager.default
        guard let pdfDoc = PDFDocument(url: sourceURL) else {
            throw PDFExtractor.PDFError.cannotOpenPDF(sourceURL.lastPathComponent)
        }
        let pageCount = max(1, pdfDoc.pageCount)

        ensureRootDirectory()
        let docRelDir = docFolderRelativePath(docFolder: docFolder, docTitle: docTitle)
        let targetDir = rootDirectoryURL.appendingPathComponent(docRelDir, isDirectory: true)
        try fm.createDirectory(at: targetDir, withIntermediateDirectories: true)

        let srcStd = sourceURL.standardizedFileURL
        let targetDirStd = targetDir.standardizedFileURL
        let targetDirPrefix = targetDirStd.path.hasSuffix("/") ? targetDirStd.path : (targetDirStd.path + "/")

        let finalPDFURL: URL
        if srcStd.path.hasPrefix(targetDirPrefix) && fm.fileExists(atPath: srcStd.path) {
            // Already inside this document's Finder folder
            finalPDFURL = srcStd
        } else {
            let rawStem = (preferredWitnessTitle?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
                ?? sourceURL.deletingPathExtension().lastPathComponent
            // Avoid redundant copy if an identical file (same filename & byte size) already exists in targetDir
            let exactCandidate = targetDir.appendingPathComponent(
                "\(Self.sanitizePathComponent(rawStem, fallback: "Edition")).pdf"
            )
            if fm.fileExists(atPath: exactCandidate.path),
               let srcSize = (try? fm.attributesOfItem(atPath: sourceURL.path)[.size]) as? UInt64,
               let dstSize = (try? fm.attributesOfItem(atPath: exactCandidate.path)[.size]) as? UInt64,
               srcSize == dstSize {
                finalPDFURL = exactCandidate
            } else {
                let dest = uniqueDestinationURL(in: targetDir, baseName: rawStem, ext: "pdf")
                try fm.copyItem(at: sourceURL, to: dest)
                finalPDFURL = dest
            }
        }

        let witnessId = "wit_\(Int(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 100...999))"
        let displayTitle = (preferredWitnessTitle?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? finalPDFURL.deletingPathExtension().lastPathComponent

        return [
            "id": witnessId,
            "title": displayTitle,
            "kind": "pdf",
            "relPath": relativePath(fromRoot: finalPDFURL),
            "pageCount": pageCount,
            "readingDirection": "rtl",
            "folioMode": "page",
            "folioStart": 1,
            "pageOffset": 0,
            "files": [] as [String],
            "finderPath": finalPDFURL.path
        ]
    }

    func importImagesSource(
        imageURLs: [URL],
        docFolder: String,
        docTitle: String,
        preferredWitnessTitle: String? = nil
    ) throws -> [String: Any] {
        let fm = FileManager.default
        let expandedURLs = collectImageURLs(from: imageURLs)
        guard !expandedURLs.isEmpty else {
            throw NSError(
                domain: "SourceLibraryManager",
                code: 10,
                userInfo: [NSLocalizedDescriptionKey: "No supported manuscript image files (.jpg, .png, .tif, .webp, .bmp, .heic) were found."]
            )
        }

        ensureRootDirectory()
        let docRelDir = docFolderRelativePath(docFolder: docFolder, docTitle: docTitle)
        let docTargetDir = rootDirectoryURL.appendingPathComponent(docRelDir, isDirectory: true)
        try fm.createDirectory(at: docTargetDir, withIntermediateDirectories: true)

        let defaultSetName: String
        if imageURLs.count == 1,
           (try? imageURLs[0].resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
            defaultSetName = imageURLs[0].lastPathComponent
        } else if expandedURLs.count == 1 {
            defaultSetName = expandedURLs[0].deletingPathExtension().lastPathComponent
        } else {
            defaultSetName = "\(expandedURLs[0].deletingPathExtension().lastPathComponent) Scans"
        }

        let witnessTitle = (preferredWitnessTitle?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? defaultSetName

        // Check if all images already live inside a subfolder of docTargetDir
        let firstParentStd = expandedURLs[0].deletingLastPathComponent().standardizedFileURL
        let docDirPrefix = docTargetDir.standardizedFileURL.path.hasSuffix("/")
            ? docTargetDir.standardizedFileURL.path
            : (docTargetDir.standardizedFileURL.path + "/")
        let allAlreadyInSameManagedSubfolder = firstParentStd.path.hasPrefix(docDirPrefix)
            && expandedURLs.allSatisfy { $0.deletingLastPathComponent().standardizedFileURL.path == firstParentStd.path }

        let witnessDirURL: URL
        var copiedFileNames: [String] = []

        if allAlreadyInSameManagedSubfolder {
            witnessDirURL = firstParentStd
            copiedFileNames = expandedURLs.map { $0.lastPathComponent }
        } else {
            witnessDirURL = uniqueDestinationURL(in: docTargetDir, baseName: witnessTitle, ext: nil)
            try fm.createDirectory(at: witnessDirURL, withIntermediateDirectories: true)

            let padWidth = max(3, String(expandedURLs.count).count)
            for (idx, srcURL) in expandedURLs.enumerated() {
                let origName = Self.sanitizePathComponent(srcURL.deletingPathExtension().lastPathComponent, fallback: "folio")
                let ext = srcURL.pathExtension.isEmpty ? "jpg" : srcURL.pathExtension.lowercased()
                // Preserve natural sort order in Finder while keeping original filename readable
                let hasLeadingDigits = origName.first?.isNumber == true
                let destFileName = hasLeadingDigits
                    ? "\(origName).\(ext)"
                    : String(format: "%0*d_%@.%@", padWidth, idx + 1, origName, ext)
                var destURL = witnessDirURL.appendingPathComponent(destFileName)
                if fm.fileExists(atPath: destURL.path) {
                    destURL = uniqueDestinationURL(in: witnessDirURL, baseName: String(format: "%0*d_%@", padWidth, idx + 1, origName), ext: ext)
                }
                try fm.copyItem(at: srcURL, to: destURL)
                copiedFileNames.append(destURL.lastPathComponent)
            }
        }

        let witnessId = "wit_\(Int(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 100...999))"
        return [
            "id": witnessId,
            "title": witnessTitle,
            "kind": "images",
            "relPath": relativePath(fromRoot: witnessDirURL),
            "pageCount": copiedFileNames.count,
            "readingDirection": "rtl",
            "folioMode": "recto_verso",
            "folioStart": 1,
            "pageOffset": 0,
            "files": copiedFileNames,
            "finderPath": witnessDirURL.path
        ]
    }

    private func collectImageURLs(from inputs: [URL]) -> [URL] {
        let fm = FileManager.default
        var collected: [URL] = []
        for url in inputs {
            let isDir = (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
            if isDir {
                if let items = try? fm.contentsOfDirectory(
                    at: url,
                    includingPropertiesForKeys: [.isRegularFileKey],
                    options: [.skipsHiddenFiles]
                ) {
                    let imgs = items.filter { Self.supportedImageExts.contains($0.pathExtension.lowercased()) }
                    collected.append(contentsOf: imgs.sorted {
                        $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending
                    })
                }
            } else if Self.supportedImageExts.contains(url.pathExtension.lowercased()) {
                collected.append(url)
            }
        }
        return collected
    }

    // MARK: - Sync Finder Folder Changes & Relocate When Doc Title/Folder Changes

    /// Scans `<Library Sources>/<docFolder>/<docTitle>/` in Finder so any PDFs or image folders
    /// the user dropped directly into Finder are discovered and returned alongside refreshed page counts.
    func scanDocFinderFolder(
        docFolder: String,
        docTitle: String,
        existingWitnesses: [[String: Any]]
    ) -> [[String: Any]] {
        let fm = FileManager.default
        var updated: [[String: Any]] = []
        var knownRelPaths = Set<String>()

        for var wit in existingWitnesses {
            guard let relPath = wit["relPath"] as? String,
                  let resolved = resolveSafeURL(forRelativePath: relPath) else {
                updated.append(wit)
                continue
            }
            knownRelPaths.insert(relPath)
            let exists = fm.fileExists(atPath: resolved.path)
            wit["existsOnDisk"] = exists
            wit["finderPath"] = resolved.path

            if exists {
                let kind = (wit["kind"] as? String) ?? "pdf"
                if kind == "images" {
                    let imgs = collectImageURLs(from: [resolved]).map { $0.lastPathComponent }
                    if !imgs.isEmpty {
                        wit["files"] = imgs
                        wit["pageCount"] = imgs.count
                    }
                } else if let pdf = PDFDocument(url: resolved) {
                    wit["pageCount"] = max(1, pdf.pageCount)
                }
            }
            updated.append(wit)
        }

        let docRelDir = docFolderRelativePath(docFolder: docFolder, docTitle: docTitle)
        let docDir = rootDirectoryURL.appendingPathComponent(docRelDir, isDirectory: true)
        guard let children = try? fm.contentsOfDirectory(
            at: docDir,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            return updated
        }

        let sortedChildren = children.sorted {
            $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending
        }

        for item in sortedChildren {
            let rel = relativePath(fromRoot: item)
            if knownRelPaths.contains(rel) { continue }

            let isDir = (try? item.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
            if !isDir && item.pathExtension.lowercased() == "pdf" {
                if let pdf = PDFDocument(url: item) {
                    updated.append([
                        "id": "wit_\(Int(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 100...999))",
                        "title": item.deletingPathExtension().lastPathComponent,
                        "kind": "pdf",
                        "relPath": rel,
                        "pageCount": max(1, pdf.pageCount),
                        "readingDirection": "rtl",
                        "folioMode": "page",
                        "folioStart": 1,
                        "pageOffset": 0,
                        "files": [] as [String],
                        "existsOnDisk": true,
                        "finderPath": item.path
                    ])
                    knownRelPaths.insert(rel)
                }
            } else if isDir {
                let imgs = collectImageURLs(from: [item]).map { $0.lastPathComponent }
                if !imgs.isEmpty {
                    updated.append([
                        "id": "wit_\(Int(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 100...999))",
                        "title": item.lastPathComponent,
                        "kind": "images",
                        "relPath": rel,
                        "pageCount": imgs.count,
                        "readingDirection": "rtl",
                        "folioMode": "recto_verso",
                        "folioStart": 1,
                        "pageOffset": 0,
                        "files": imgs,
                        "existsOnDisk": true,
                        "finderPath": item.path
                    ])
                    knownRelPaths.insert(rel)
                }
            }
        }

        return updated
    }

    /// Relocates witness files in Finder when a document's `folder` or `title` changes in the Library,
    /// keeping the Finder hierarchy cleanly mirrored with the app sidebar.
    func relocateWitnessesForDoc(
        newDocFolder: String,
        newDocTitle: String,
        witnesses: [[String: Any]]
    ) -> [[String: Any]] {
        guard !witnesses.isEmpty else { return witnesses }
        let fm = FileManager.default
        ensureRootDirectory()

        let targetRelDir = docFolderRelativePath(docFolder: newDocFolder, docTitle: newDocTitle)
        let targetDir = rootDirectoryURL.appendingPathComponent(targetRelDir, isDirectory: true).standardizedFileURL
        try? fm.createDirectory(at: targetDir, withIntermediateDirectories: true)

        var oldParentDirs = Set<URL>()
        var updated: [[String: Any]] = []

        for var wit in witnesses {
            guard let oldRel = wit["relPath"] as? String,
                  let oldURL = resolveSafeURL(forRelativePath: oldRel),
                  fm.fileExists(atPath: oldURL.path) else {
                updated.append(wit)
                continue
            }

            let oldParent = oldURL.deletingLastPathComponent().standardizedFileURL
            if oldParent.path == targetDir.path {
                wit["finderPath"] = oldURL.path
                updated.append(wit)
                continue
            }

            let ext = oldURL.pathExtension
            let stem = ext.isEmpty ? oldURL.lastPathComponent : oldURL.deletingPathExtension().lastPathComponent
            let destURL = uniqueDestinationURL(in: targetDir, baseName: stem, ext: ext.isEmpty ? nil : ext)
            do {
                try fm.moveItem(at: oldURL, to: destURL)
                oldParentDirs.insert(oldParent)
                wit["relPath"] = relativePath(fromRoot: destURL)
                wit["finderPath"] = destURL.path
            } catch {
                // Keep existing path if move fails
            }
            updated.append(wit)
        }

        for dir in oldParentDirs {
            pruneEmptyDirectoriesUpward(from: dir)
        }
        renderCache.removeAllObjects()
        return updated
    }

    /// Drops rendered pages (after files were moved or renamed on disk, e.g. by the library vault).
    func clearRenderCache() {
        renderCache.removeAllObjects()
    }

    func removeWitnessFromDiskIfRequested(relPath: String) {
        guard let url = resolveSafeURL(forRelativePath: relPath),
              FileManager.default.fileExists(atPath: url.path) else { return }
        let parent = url.deletingLastPathComponent()
        try? FileManager.default.trashItem(at: url, resultingItemURL: nil)
        pruneEmptyDirectoriesUpward(from: parent)
        renderCache.removeAllObjects()
    }

    private func pruneEmptyDirectoriesUpward(from startDir: URL) {
        let fm = FileManager.default
        let rootStd = rootDirectoryURL.standardizedFileURL.path
        var cur = startDir.standardizedFileURL
        while cur.path.count > rootStd.count && cur.path.hasPrefix(rootStd) {
            let contents = (try? fm.contentsOfDirectory(atPath: cur.path))?.filter { $0 != ".DS_Store" } ?? ["nonempty"]
            if contents.isEmpty {
                try? fm.removeItem(at: cur)
                cur = cur.deletingLastPathComponent().standardizedFileURL
            } else {
                break
            }
        }
    }

    // MARK: - Show in Finder

    func revealInFinder(relPath: String?, pageIndex: Int?, files: [String]?, docFolder: String?, docTitle: String?) -> Bool {
        let fm = FileManager.default
        ensureRootDirectory()

        if let relPath = relPath, !relPath.isEmpty, let resolved = resolveSafeURL(forRelativePath: relPath) {
            if fm.fileExists(atPath: resolved.path) {
                let isDir = (try? resolved.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
                if isDir,
                   let pageIndex = pageIndex,
                   let files = files,
                   pageIndex >= 1,
                   pageIndex <= files.count {
                    let specificImg = resolved.appendingPathComponent(files[pageIndex - 1])
                    if fm.fileExists(atPath: specificImg.path) {
                        NSWorkspace.shared.activateFileViewerSelecting([specificImg])
                        return true
                    }
                }
                NSWorkspace.shared.activateFileViewerSelecting([resolved])
                return true
            }
        }

        if let docTitle = docTitle, !docTitle.isEmpty {
            let docRel = docFolderRelativePath(docFolder: docFolder ?? "", docTitle: docTitle)
            let docDir = rootDirectoryURL.appendingPathComponent(docRel, isDirectory: true)
            try? fm.createDirectory(at: docDir, withIntermediateDirectories: true)
            NSWorkspace.shared.open(docDir)
            return true
        }

        NSWorkspace.shared.open(rootDirectoryURL)
        return true
    }

    // MARK: - Concrete File Path Resolution for OCR Integration

    func resolveWitnessPageSource(
        relPath: String,
        kind: String,
        pageNumber: Int,
        files: [String]?
    ) -> (pdfPath: String?, pageNumber: Int?, imagePath: String?) {
        guard let resolved = resolveSafeURL(forRelativePath: relPath) else {
            return (nil, nil, nil)
        }
        if kind == "images" {
            let list = (files?.isEmpty == false)
                ? files!
                : collectImageURLs(from: [resolved]).map { $0.lastPathComponent }
            let idx = max(0, min(list.count - 1, pageNumber - 1))
            guard idx >= 0 && idx < list.count else { return (nil, nil, nil) }
            let imgURL = resolved.appendingPathComponent(list[idx])
            return (nil, nil, imgURL.path)
        } else {
            return (resolved.path, max(1, pageNumber), nil)
        }
    }

    // MARK: - Fast On-Demand Page & Image Serving (`source://`)

    func serveSourceAsset(url: URL) -> (data: Data, mimeType: String)? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }
        let kind = (url.host ?? "").lowercased()
        let qItems = components.queryItems ?? []
        let relPath = qItems.first(where: { $0.name == "path" })?.value ?? ""
        guard let baseURL = resolveSafeURL(forRelativePath: relPath) else {
            return nil
        }

        if kind == "pdf" {
            let pageStr = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let pageNum = max(1, Int(pageStr) ?? 1)
            let maxPx = CGFloat(max(900, min(4000, Int(qItems.first(where: { $0.name == "maxPx" })?.value ?? "2400") ?? 2400)))
            let cacheKey = "\(baseURL.path)#p=\(pageNum)#px=\(Int(maxPx))" as NSString
            if let cached = renderCache.object(forKey: cacheKey) {
                return (cached as Data, "image/jpeg")
            }
            guard let pdfDoc = PDFDocument(url: baseURL),
                  pageNum <= pdfDoc.pageCount,
                  let page = pdfDoc.page(at: pageNum - 1),
                  let rendered = Self.renderPDFPageToJPEG(page: page, maxDimensionPx: maxPx) else {
                return nil
            }
            renderCache.setObject(rendered as NSData, forKey: cacheKey, cost: rendered.count)
            return (rendered, "image/jpeg")
        } else if kind == "image" {
            let fileParam = qItems.first(where: { $0.name == "file" })?.value ?? ""
            let isDir = (try? baseURL.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
            let targetURL: URL
            if isDir {
                let cleanFile = (fileParam as NSString).lastPathComponent
                guard !cleanFile.isEmpty else { return nil }
                targetURL = baseURL.appendingPathComponent(cleanFile)
            } else {
                targetURL = baseURL
            }
            guard FileManager.default.fileExists(atPath: targetURL.path) else { return nil }
            let ext = targetURL.pathExtension.lowercased()
            // Convert TIFF / BMP / HEIC seamlessly to JPEG for WebKit <img> compatibility
            if ext == "tif" || ext == "tiff" || ext == "bmp" || ext == "heic" {
                let cacheKey = "imgconv#\(targetURL.path)" as NSString
                if let cached = renderCache.object(forKey: cacheKey) {
                    return (cached as Data, "image/jpeg")
                }
                if let converted = Self.transcodeImageToJPEG(at: targetURL, maxDimensionPx: 3400) {
                    renderCache.setObject(converted as NSData, forKey: cacheKey, cost: converted.count)
                    return (converted, "image/jpeg")
                }
            }
            guard let rawData = try? Data(contentsOf: targetURL) else { return nil }
            return (rawData, Self.mimeType(forExtension: ext))
        }
        return nil
    }

    private static func mimeType(forExtension ext: String) -> String {
        switch ext {
        case "png": return "image/png"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        default: return "image/jpeg"
        }
    }

    private static func transcodeImageToJPEG(at url: URL, maxDimensionPx: CGFloat) -> Data? {
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: Int(maxDimensionPx)
        ]
        guard let cgImg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, cgImg, [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary)
        guard CGImageDestinationFinalize(dest), out.length > 0 else { return nil }
        return out as Data
    }

    private static func renderPDFPageToJPEG(page: PDFPage, maxDimensionPx: CGFloat) -> Data? {
        let crop = page.bounds(for: .cropBox)
        let box: PDFDisplayBox = (crop.width > 1 && crop.height > 1) ? .cropBox : .mediaBox
        let rawBounds = page.bounds(for: box)
        guard rawBounds.width > 1 && rawBounds.height > 1 else { return nil }

        let rot = ((page.rotation % 360) + 360) % 360
        let displayW = (rot == 90 || rot == 270) ? rawBounds.height : rawBounds.width
        let displayH = (rot == 90 || rot == 270) ? rawBounds.width : rawBounds.height

        let baseScale: CGFloat = 2.6
        let naturalMax = max(displayW * baseScale, displayH * baseScale)
        let scale = naturalMax > maxDimensionPx ? (maxDimensionPx / max(displayW, displayH)) : baseScale

        let pxW = max(1, Int((displayW * scale).rounded()))
        let pxH = max(1, Int((displayH * scale).rounded()))

        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
        guard let ctx = CGContext(
            data: nil,
            width: pxW,
            height: pxH,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else { return nil }

        ctx.setFillColor(CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0))
        ctx.fill(CGRect(x: 0, y: 0, width: pxW, height: pxH))
        ctx.interpolationQuality = .high
        ctx.scaleBy(x: scale, y: scale)
        // Draw through Core Graphics: getDrawingTransform maps the crop/media box (with its origin offset)
        // and the page's own /Rotate into the upright output rect exactly once. (PDFPage.draw(with:to:)
        // already applies the page transform itself, so concatenating transform(for:) first rotated
        // /Rotate 90/270 pages twice — upside down, shifted, half blank.)
        guard let cgPage = page.pageRef else { return nil }
        let cgBox: CGPDFBox = (box == .cropBox) ? .cropBox : .mediaBox
        let target = CGRect(x: 0, y: 0, width: displayW, height: displayH)
        ctx.concatenate(cgPage.getDrawingTransform(cgBox, rect: target, rotate: 0, preserveAspectRatio: true))
        ctx.clip(to: cgPage.getBoxRect(cgBox))
        ctx.drawPDFPage(cgPage)

        guard let cgImage = ctx.makeImage() else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, cgImage, [kCGImageDestinationLossyCompressionQuality: 0.87] as CFDictionary)
        guard CGImageDestinationFinalize(dest), out.length > 0 else { return nil }
        return out as Data
    }
}

/// Custom `WKURLSchemeHandler` serving `source://pdf/<page>?path=...` and `source://image/<idx>?path=...&file=...`
/// asynchronously on a background queue so main-thread UI scrolling stays 60fps smooth.
final class SourceSchemeHandler: NSObject, WKURLSchemeHandler {
    private let renderQueue = DispatchQueue(
        label: "edu.berkeley.local.ClassicalJapaneseWorkbench.sourcescheme",
        qos: .userInitiated,
        attributes: .concurrent
    )
    private let activeLock = NSLock()
    private var cancelledTasks = Set<ObjectIdentifier>()

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: "SourceSchemeHandler", code: 400))
            return
        }
        let taskKey = ObjectIdentifier(urlSchemeTask as AnyObject)
        renderQueue.async { [weak self] in
            guard let self = self else { return }
            let asset = SourceLibraryManager.shared.serveSourceAsset(url: url)
            DispatchQueue.main.async {
                self.activeLock.lock()
                let wasCancelled = self.cancelledTasks.remove(taskKey) != nil
                self.activeLock.unlock()
                guard !wasCancelled else { return }

                if let asset = asset {
                    let response = HTTPURLResponse(
                        url: url,
                        statusCode: 200,
                        httpVersion: "HTTP/1.1",
                        headerFields: [
                            "Content-Type": asset.mimeType,
                            "Cache-Control": "no-store"
                        ]
                    ) ?? URLResponse(url: url, mimeType: asset.mimeType, expectedContentLength: asset.data.count, textEncodingName: nil)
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
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let taskKey = ObjectIdentifier(urlSchemeTask as AnyObject)
        activeLock.lock()
        cancelledTasks.insert(taskKey)
        activeLock.unlock()
    }
}
