import Foundation
import AppKit
import PDFKit

/// Native local runner for NDL Lab's `ndlkotenocr-lite` (RTMDet + PARSeq ONNX, CPU-only).
/// Runs strictly offline via the bundled/local Python virtual environment on demand.
final class KotenOCRService {
    static let shared = KotenOCRService()

    private let lock = NSLock()
    private var activeProcess: Process?
    private var cancelled = false

    private init() {}

    struct Installation {
        let repoDir: URL
        let srcDir: URL
        let ocrScript: URL
        let pythonURL: URL
    }

    /// Searches standard locations next to the .app bundle and in the local workspace.
    func locateInstallation() -> Installation? {
        let fm = FileManager.default
        var candidates: [URL] = []

        // 1. Sibling `ndlkotenocr-lite/` right next to `Classical Japanese Workbench.app`
        let appParent = Bundle.main.bundleURL.deletingLastPathComponent()
        candidates.append(appParent.appendingPathComponent("ndlkotenocr-lite", isDirectory: true))

        // 2. Inside Resources/ndlkotenocr-lite if ever bundled
        if let resURL = Bundle.main.resourceURL {
            candidates.append(resURL.appendingPathComponent("ndlkotenocr-lite", isDirectory: true))
        }

        // 3. Current working directory / explicit local project folder
        candidates.append(URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent("ndlkotenocr-lite", isDirectory: true))
        let homeDir = fm.homeDirectoryForCurrentUser
        candidates.append(homeDir.appendingPathComponent("Classical Japanese Workbench Local/ndlkotenocr-lite", isDirectory: true))
        candidates.append(homeDir.appendingPathComponent("ndlkotenocr-lite", isDirectory: true))

        for repo in candidates {
            let srcDir = repo.appendingPathComponent("src", isDirectory: true)
            let ocrScript = srcDir.appendingPathComponent("ocr.py")
            guard fm.fileExists(atPath: ocrScript.path) else { continue }

            let venvPy = repo.appendingPathComponent(".venv/bin/python")
            let venvPy3 = repo.appendingPathComponent(".venv/bin/python3")
            let pythonURL: URL
            if fm.isExecutableFile(atPath: venvPy.path) {
                pythonURL = venvPy
            } else if fm.isExecutableFile(atPath: venvPy3.path) {
                pythonURL = venvPy3
            } else {
                pythonURL = URL(fileURLWithPath: "/usr/bin/python3")
            }
            return Installation(repoDir: repo, srcDir: srcDir, ocrScript: ocrScript, pythonURL: pythonURL)
        }
        return nil
    }

    func status() -> [String: Any] {
        if let inst = locateInstallation() {
            return [
                "available": true,
                "repoPath": inst.repoDir.path,
                "pythonPath": inst.pythonURL.path,
                "message": "NDL古典籍OCR-Lite ready (offline CPU)"
            ]
        }
        return [
            "available": false,
            "repoPath": "",
            "pythonPath": "",
            "message": "ndlkotenocr-lite not found next to app"
        ]
    }

    func cancelCurrent() {
        lock.lock()
        cancelled = true
        let proc = activeProcess
        lock.unlock()
        if let proc = proc, proc.isRunning {
            proc.terminate()
        }
    }

    func runOCR(pdfPath: String?, pageNumber: Int?, imagePath: String?, imageBase64: String?) throws -> [String: Any] {
        guard let inst = locateInstallation() else {
            throw NSError(
                domain: "KotenOCRService",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "ndlkotenocr-lite folder not found next to Classical Japanese Workbench.app."]
            )
        }

        let fm = FileManager.default
        let tmpDir = fm.temporaryDirectory.appendingPathComponent("cjw_kotenocr_\(UUID().uuidString)", isDirectory: true)
        let outDir = tmpDir.appendingPathComponent("out", isDirectory: true)
        try fm.createDirectory(at: outDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: tmpDir) }

        let inputImageURL: URL
        if let pdfPath = pdfPath, !pdfPath.isEmpty, let pageNum = pageNumber {
            let pdfURL = URL(fileURLWithPath: pdfPath)
            guard let doc = PDFDocument(url: pdfURL),
                  pageNum >= 1, pageNum <= doc.pageCount,
                  let page = doc.page(at: pageNum - 1) else {
                throw NSError(domain: "KotenOCRService", code: 2, userInfo: [NSLocalizedDescriptionKey: "Could not load PDF page \(pageNum)."])
            }
            guard let pngData = renderPDFPageToPNG(page: page, maxDimensionPx: 2200) else {
                throw NSError(domain: "KotenOCRService", code: 3, userInfo: [NSLocalizedDescriptionKey: "Could not render PDF page \(pageNum) to image."])
            }
            inputImageURL = tmpDir.appendingPathComponent(String(format: "page_%04d.png", pageNum))
            try pngData.write(to: inputImageURL, options: .atomic)
        } else if let imagePath = imagePath, !imagePath.isEmpty {
            let srcURL = URL(fileURLWithPath: imagePath)
            guard fm.fileExists(atPath: srcURL.path) else {
                throw NSError(domain: "KotenOCRService", code: 4, userInfo: [NSLocalizedDescriptionKey: "Image file not found: \(imagePath)"])
            }
            let ext = srcURL.pathExtension.isEmpty ? "png" : srcURL.pathExtension.lowercased()
            // Copy to pure-ASCII temp path (ndlkotenocr-lite warns against non-ASCII paths)
            inputImageURL = tmpDir.appendingPathComponent("input.\(ext)")
            try fm.copyItem(at: srcURL, to: inputImageURL)
        } else if let b64 = imageBase64, !b64.isEmpty, let data = Data(base64Encoded: b64) {
            inputImageURL = tmpDir.appendingPathComponent("input.png")
            try data.write(to: inputImageURL, options: .atomic)
        } else {
            throw NSError(domain: "KotenOCRService", code: 5, userInfo: [NSLocalizedDescriptionKey: "No PDF page or image provided for Koten OCR."])
        }

        let startTime = Date()
        let proc = Process()
        proc.executableURL = inst.pythonURL
        proc.currentDirectoryURL = inst.srcDir
        proc.arguments = [
            inst.ocrScript.path,
            "--sourceimg", inputImageURL.path,
            "--output", outDir.path
        ]

        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        proc.standardOutput = stdoutPipe
        proc.standardError = stderrPipe

        lock.lock()
        cancelled = false
        activeProcess = proc
        lock.unlock()

        defer {
            lock.lock()
            if activeProcess === proc { activeProcess = nil }
            lock.unlock()
        }

        try proc.run()
        proc.waitUntilExit()

        lock.lock()
        let wasCancelled = cancelled
        lock.unlock()

        if wasCancelled {
            throw NSError(domain: "KotenOCRService", code: 99, userInfo: [NSLocalizedDescriptionKey: "Cancelled by user."])
        }

        let errData = stderrPipe.fileHandleForReading.readDataToEndOfFile()
        let errStr = String(data: errData, encoding: .utf8) ?? ""

        guard proc.terminationStatus == 0 else {
            let snippet = errStr.trimmingCharacters(in: .whitespacesAndNewlines).suffix(400)
            throw NSError(
                domain: "KotenOCRService",
                code: Int(proc.terminationStatus),
                userInfo: [NSLocalizedDescriptionKey: "NDL古典籍OCR-Lite failed (exit \(proc.terminationStatus)): \(snippet)"]
            )
        }

        // Read the generated .txt file from outDir
        let outFiles = (try? fm.contentsOfDirectory(at: outDir, includingPropertiesForKeys: nil)) ?? []
        let txtFile = outFiles.first(where: { $0.pathExtension.lowercased() == "txt" })
        let rawText = (txtFile.flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        let lines = rawText
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }

        let elapsedMs = Int(Date().timeIntervalSince(startTime) * 1000.0)
        return [
            "text": rawText,
            "lines": lines,
            "lineCount": lines.count,
            "elapsedMs": elapsedMs
        ]
    }

    private func renderPDFPageToPNG(page: PDFPage, maxDimensionPx: CGFloat) -> Data? {
        let crop = page.bounds(for: .cropBox)
        let box: PDFDisplayBox = (crop.width > 1 && crop.height > 1) ? .cropBox : .mediaBox
        let raw = page.bounds(for: box)
        let rot = ((page.rotation % 360) + 360) % 360
        // Upright size (a /Rotate 90/270 page swaps width and height)
        let bounds = (rot == 90 || rot == 270)
            ? CGRect(x: 0, y: 0, width: raw.height, height: raw.width)
            : CGRect(x: 0, y: 0, width: raw.width, height: raw.height)
        guard bounds.width > 0 && bounds.height > 0 else { return nil }
        let longest = max(bounds.width, bounds.height)
        let scale = min(3.0, maxDimensionPx / longest)
        let pixelW = max(1, Int((bounds.width * scale).rounded()))
        let pixelH = max(1, Int((bounds.height * scale).rounded()))

        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: pixelW,
            pixelsHigh: pixelH,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else { return nil }

        NSGraphicsContext.saveGraphicsState()
        if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
            NSGraphicsContext.current = ctx
            let cg = ctx.cgContext
            cg.setFillColor(NSColor.white.cgColor)
            cg.fill(CGRect(x: 0, y: 0, width: pixelW, height: pixelH))
            cg.scaleBy(x: scale, y: scale)
            if let cgPage = page.pageRef {
                let cgBox: CGPDFBox = (box == .cropBox) ? .cropBox : .mediaBox
                cg.concatenate(cgPage.getDrawingTransform(cgBox, rect: bounds, rotate: 0, preserveAspectRatio: true))
                cg.clip(to: cgPage.getBoxRect(cgBox))
                cg.drawPDFPage(cgPage)
            }
        }
        NSGraphicsContext.restoreGraphicsState()

        return rep.representation(using: .png, properties: [:])
    }
}
