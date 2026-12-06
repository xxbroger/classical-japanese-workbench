import AppKit
import Foundation
import ImageIO
import PDFKit
import UniformTypeIdentifiers

/// Native macOS service for single-character Kuzushiji classification powered by `SakanaAI/Metom` (Apache-2.0).
/// Crops any user-drawn rectangle on a PDF page or manuscript scan, generates a crisp glyph preview,
/// and queries a warm offline local Python worker (`metom/metom_worker.py`) for top-k character candidates.
final class MetomService {
    static let shared = MetomService()

    private let workerQueue = DispatchQueue(label: "edu.berkeley.local.ClassicalJapaneseWorkbench.metom", qos: .userInitiated)
    private let stateLock = NSLock()
    private var isInstalling = false

    private var workerProcess: Process?
    private var workerStdin: FileHandle?
    private var workerStdout: FileHandle?
    private var stdoutRemainder = Data()

    private init() {}

    func locateMetomDirectory() -> URL {
        let fm = FileManager.default
        var candidates: [URL] = []

        let appParent = Bundle.main.bundleURL.deletingLastPathComponent().standardizedFileURL
        candidates.append(appParent.appendingPathComponent("metom", isDirectory: true))

        if let resURL = Bundle.main.resourceURL {
            candidates.append(resURL.appendingPathComponent("metom", isDirectory: true))
        }

        candidates.append(URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent("metom", isDirectory: true))
        let homeDir = fm.homeDirectoryForCurrentUser
        candidates.append(homeDir.appendingPathComponent("Classical Japanese Workbench Local/metom", isDirectory: true))

        for dir in candidates {
            if fm.fileExists(atPath: dir.appendingPathComponent("metom_worker.py").path) {
                return dir.standardizedFileURL
            }
        }
        return candidates[0]
    }

    func isModelReady(in dir: URL? = nil) -> Bool {
        let fm = FileManager.default
        let base = dir ?? locateMetomDirectory()
        let venvPy = base.appendingPathComponent(".venv/bin/python").path
        let configJson = base.appendingPathComponent("model_repo/config.json").path
        let readyFlag = base.appendingPathComponent("READY").path
        return fm.isExecutableFile(atPath: venvPy)
            && fm.fileExists(atPath: configJson)
            && fm.fileExists(atPath: readyFlag)
    }

    func status() -> [String: Any] {
        let dir = locateMetomDirectory()
        let ready = isModelReady(in: dir)
        stateLock.lock()
        let installing = isInstalling
        stateLock.unlock()
        return [
            "installed": ready,
            "installing": installing,
            "metomDir": dir.path,
            "message": ready
                ? "SakanaAI/Metom ready (offline local ViT)"
                : (installing ? "Downloading & setting up SakanaAI/Metom…" : "One-time download required (~23 MB model)")
        ]
    }

    /// Runs `metom/setup_metom.sh` once to set up the isolated venv and cache `SakanaAI/Metom` locally for offline use.
    func installModel(completion: @escaping ([String: Any]?, String?) -> Void) {
        let dir = locateMetomDirectory()
        let scriptURL = dir.appendingPathComponent("setup_metom.sh")
        guard FileManager.default.fileExists(atPath: scriptURL.path) else {
            completion(nil, "setup_metom.sh not found in \(dir.path)")
            return
        }

        stateLock.lock()
        if isInstalling {
            stateLock.unlock()
            completion(status(), nil)
            return
        }
        isInstalling = true
        stateLock.unlock()

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            defer {
                self.stateLock.lock()
                self.isInstalling = false
                self.stateLock.unlock()
            }

            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/bin/bash")
            proc.arguments = [scriptURL.path]
            proc.currentDirectoryURL = dir

            let outPipe = Pipe()
            let errPipe = Pipe()
            proc.standardOutput = outPipe
            proc.standardError = errPipe

            do {
                try proc.run()
                let outData = outPipe.fileHandleForReading.readDataToEndOfFile()
                let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
                proc.waitUntilExit()

                if proc.terminationStatus == 0 && self.isModelReady(in: dir) {
                    DispatchQueue.main.async {
                        completion(self.status(), nil)
                    }
                } else {
                    let errStr = String(data: errData, encoding: .utf8) ?? ""
                    let outStr = String(data: outData, encoding: .utf8) ?? ""
                    let combined = (errStr.isEmpty ? outStr : errStr).trimmingCharacters(in: .whitespacesAndNewlines)
                    let tail = String(combined.suffix(500))
                    DispatchQueue.main.async {
                        completion(nil, "Metom setup failed (exit \(proc.terminationStatus)): \(tail)")
                    }
                }
            } catch {
                DispatchQueue.main.async {
                    completion(nil, error.localizedDescription)
                }
            }
        }
    }

    struct NormalizedCrop {
        let x: CGFloat
        let y: CGFloat
        let w: CGFloat
        let h: CGFloat
    }

    func inspectCrop(
        relPath: String,
        kind: String,
        pageNumber: Int,
        files: [String]?,
        crop: NormalizedCrop,
        rotationDegrees: Int,
        topK: Int = 8,
        orientation: String = "auto"
    ) throws -> [String: Any] {
        let dir = locateMetomDirectory()
        let metomReady = isModelReady(in: dir)
        let parseqReady = ParseqCropService.shared.isAvailable()

        guard metomReady || parseqReady else {
            return [
                "ok": false,
                "needsInstall": true,
                "status": status()
            ]
        }

        let resolved = SourceLibraryManager.shared.resolveWitnessPageSource(
            relPath: relPath,
            kind: kind,
            pageNumber: pageNumber,
            files: files
        )

        guard let fullCG = try loadPageCGImage(
            pdfPath: resolved.pdfPath,
            pageNumber: resolved.pageNumber,
            imagePath: resolved.imagePath,
            rotationDegrees: rotationDegrees
        ) else {
            throw NSError(
                domain: "MetomService",
                code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Could not load source image for character crop."]
            )
        }

        guard let croppedCG = Self.cropSingleGlyph(from: fullCG, norm: crop),
              let pngData = Self.encodePNG(cgImage: croppedCG) else {
            throw NSError(
                domain: "MetomService",
                code: 3,
                userInfo: [NSLocalizedDescriptionKey: "Selected region is too small—drag a box around a character or phrase."]
            )
        }

        let tmpURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("cjw_crop_\(UUID().uuidString).png")
        try pngData.write(to: tmpURL, options: .atomic)
        defer { try? FileManager.default.removeItem(at: tmpURL) }

        let group = DispatchGroup()
        let resLock = NSLock()
        var parseqResult: [String: Any] = ["ok": false, "available": parseqReady]
        var metomResult: [String: Any] = ["ok": false, "installed": metomReady]

        if parseqReady {
            group.enter()
            DispatchQueue.global(qos: .userInitiated).async {
                defer { group.leave() }
                do {
                    let pRes = try ParseqCropService.shared.predictImage(
                        at: tmpURL,
                        topK: min(8, topK),
                        orientation: orientation
                    )
                    resLock.lock()
                    parseqResult = pRes
                    resLock.unlock()
                } catch {
                    resLock.lock()
                    parseqResult = [
                        "ok": false,
                        "available": true,
                        "error": error.localizedDescription
                    ]
                    resLock.unlock()
                }
            }
        }

        if metomReady {
            group.enter()
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                defer { group.leave() }
                guard let self = self else { return }
                do {
                    var mRes = try self.workerQueue.sync { () throws -> [String: Any] in
                        try self.ensureWorkerRunningLocked(metomDir: dir, mockMode: false)
                        return try self.sendWorkerRequestLocked([
                            "imagePath": tmpURL.path,
                            "topK": max(1, min(15, topK))
                        ])
                    }
                    mRes["installed"] = true
                    resLock.lock()
                    metomResult = mRes
                    resLock.unlock()
                } catch {
                    resLock.lock()
                    metomResult = [
                        "ok": false,
                        "installed": true,
                        "error": error.localizedDescription
                    ]
                    resLock.unlock()
                }
            }
        }

        group.wait()

        let metomOk = (metomResult["ok"] as? Bool) == true
        let parseqOk = (parseqResult["ok"] as? Bool) == true
        if !metomOk && !parseqOk {
            let errMsg = (parseqResult["error"] as? String) ?? (metomResult["error"] as? String) ?? "Crop recognition failed."
            throw NSError(domain: "MetomService", code: 15, userInfo: [NSLocalizedDescriptionKey: errMsg])
        }

        let metomCandidates = (metomResult["candidates"] as? [[String: Any]]) ?? []
        let primaryElapsed = (parseqResult["elapsedMs"] as? Int) ?? (metomResult["elapsedMs"] as? Int) ?? 0
        return [
            "ok": true,
            "cropDataUrl": "data:image/png;base64,\(pngData.base64EncodedString())",
            "cropWidth": croppedCG.width,
            "cropHeight": croppedCG.height,
            "elapsedMs": primaryElapsed,
            "parseq": parseqResult,
            "metom": metomResult,
            "candidates": metomCandidates,
            "savedCorrectionCount": ParseqCropService.shared.savedCorrectionCount()
        ]
    }

    func shutdown() {
        workerQueue.sync {
            stopWorkerLocked()
        }
    }

    /// Lightweight offline self-test verifying crop encoding and JSON worker IPC protocol without network access.
    func runProtocolSelfTest() -> Bool {
        let dir = locateMetomDirectory()
        let workerPy = dir.appendingPathComponent("metom_worker.py")
        guard FileManager.default.fileExists(atPath: workerPy.path) else { return false }
        return workerQueue.sync {
            do {
                stopWorkerLocked()
                try ensureWorkerRunningLocked(metomDir: dir, mockMode: true)
                let res = try sendWorkerRequestLocked(["imagePath": "/tmp/mock.png", "topK": 3])
                stopWorkerLocked()
                let ok = (res["ok"] as? Bool) == true
                let cands = (res["candidates"] as? [[String: Any]]) ?? []
                return ok && !cands.isEmpty
            } catch {
                stopWorkerLocked()
                return false
            }
        }
    }

    // MARK: - Persistent Worker Management (on `workerQueue`)

    private func ensureWorkerRunningLocked(metomDir: URL, mockMode: Bool) throws {
        if let proc = workerProcess, proc.isRunning, workerStdin != nil, workerStdout != nil {
            return
        }
        stopWorkerLocked()

        let workerScript = metomDir.appendingPathComponent("metom_worker.py")
        let pythonExec: URL
        if mockMode {
            pythonExec = URL(fileURLWithPath: "/usr/bin/python3")
        } else {
            let venvPy = metomDir.appendingPathComponent(".venv/bin/python")
            pythonExec = FileManager.default.isExecutableFile(atPath: venvPy.path)
                ? venvPy
                : URL(fileURLWithPath: "/usr/bin/python3")
        }

        let proc = Process()
        proc.executableURL = pythonExec
        proc.currentDirectoryURL = metomDir
        proc.arguments = mockMode ? [workerScript.path, "--protocol-test"] : [workerScript.path]

        let inPipe = Pipe()
        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardInput = inPipe
        proc.standardOutput = outPipe
        proc.standardError = errPipe

        stdoutRemainder.removeAll()
        try proc.run()

        workerProcess = proc
        workerStdin = inPipe.fileHandleForWriting
        workerStdout = outPipe.fileHandleForReading

        guard let readyLine = readLineFromWorkerLocked(),
              let readyObj = (try? JSONSerialization.jsonObject(with: readyLine)) as? [String: Any],
              (readyObj["status"] as? String) == "ready" else {
            let errData = (try? errPipe.fileHandleForReading.read(upToCount: 4096)) ?? Data()
            let errMsg = String(data: errData, encoding: .utf8) ?? "Worker failed to start"
            stopWorkerLocked()
            throw NSError(domain: "MetomService", code: 10, userInfo: [NSLocalizedDescriptionKey: errMsg])
        }
    }

    private func sendWorkerRequestLocked(_ payload: [String: Any]) throws -> [String: Any] {
        guard let stdin = workerStdin else {
            throw NSError(domain: "MetomService", code: 11, userInfo: [NSLocalizedDescriptionKey: "Metom worker stdin unavailable"])
        }
        let jsonData = try JSONSerialization.data(withJSONObject: payload)
        var lineData = jsonData
        lineData.append(0x0A) // '\n'
        try stdin.write(contentsOf: lineData)

        guard let respLine = readLineFromWorkerLocked(),
              let obj = (try? JSONSerialization.jsonObject(with: respLine)) as? [String: Any] else {
            stopWorkerLocked()
            throw NSError(domain: "MetomService", code: 12, userInfo: [NSLocalizedDescriptionKey: "Invalid response from Metom worker"])
        }
        if let ok = obj["ok"] as? Bool, !ok {
            let err = (obj["error"] as? String) ?? "Metom prediction failed"
            throw NSError(domain: "MetomService", code: 13, userInfo: [NSLocalizedDescriptionKey: err])
        }
        return obj
    }

    private func readLineFromWorkerLocked() -> Data? {
        guard let stdout = workerStdout else { return nil }
        let fd = stdout.fileDescriptor
        guard fd >= 0 else { return nil }
        var buf = [UInt8](repeating: 0, count: 4096)
        while true {
            if let nlRange = stdoutRemainder.firstIndex(of: 0x0A) {
                let line = stdoutRemainder.subdata(in: 0..<nlRange)
                stdoutRemainder.removeSubrange(0...nlRange)
                return line
            }
            let n = Darwin.read(fd, &buf, buf.count)
            if n > 0 {
                stdoutRemainder.append(buf, count: n)
            } else if n < 0 && errno == EINTR {
                continue
            } else {
                return nil
            }
        }
    }

    private func stopWorkerLocked() {
        if let stdin = workerStdin {
            if let quitData = "{\"cmd\":\"quit\"}\n".data(using: .utf8) {
                try? stdin.write(contentsOf: quitData)
            }
            try? stdin.close()
        }
        if let proc = workerProcess, proc.isRunning {
            proc.terminate()
        }
        workerProcess = nil
        workerStdin = nil
        workerStdout = nil
        stdoutRemainder.removeAll()
    }

    // MARK: - CoreGraphics Page Loading, Rotation & Glyph Cropping

    private func loadPageCGImage(
        pdfPath: String?,
        pageNumber: Int?,
        imagePath: String?,
        rotationDegrees: Int
    ) throws -> CGImage? {
        let baseCG: CGImage?
        if let pdfPath = pdfPath, !pdfPath.isEmpty, let pageNum = pageNumber {
            guard let doc = PDFDocument(url: URL(fileURLWithPath: pdfPath)),
                  pageNum >= 1, pageNum <= doc.pageCount,
                  let page = doc.page(at: pageNum - 1) else {
                return nil
            }
            baseCG = Self.renderPDFPageToCGImage(page: page, maxDimensionPx: 2800)
        } else if let imagePath = imagePath, !imagePath.isEmpty {
            let url = URL(fileURLWithPath: imagePath)
            guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
            let opts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 3400
            ]
            baseCG = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary)
        } else {
            baseCG = nil
        }

        guard let cg = baseCG else { return nil }
        let normRot = ((rotationDegrees % 360) + 360) % 360
        if normRot == 0 { return cg }
        return Self.rotateCGImage(cg, degreesClockwise: normRot)
    }

    private static func renderPDFPageToCGImage(page: PDFPage, maxDimensionPx: CGFloat) -> CGImage? {
        let crop = page.bounds(for: .cropBox)
        let box: PDFDisplayBox = (crop.width > 1 && crop.height > 1) ? .cropBox : .mediaBox
        let rawBounds = page.bounds(for: box)
        guard rawBounds.width > 1 && rawBounds.height > 1 else { return nil }

        let rot = ((page.rotation % 360) + 360) % 360
        let displayW = (rot == 90 || rot == 270) ? rawBounds.height : rawBounds.width
        let displayH = (rot == 90 || rot == 270) ? rawBounds.width : rawBounds.height

        let baseScale: CGFloat = 2.8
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

        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: pxW, height: pxH))
        ctx.interpolationQuality = .high
        ctx.scaleBy(x: scale, y: scale)
        ctx.concatenate(page.transform(for: box))
        page.draw(with: box, to: ctx)
        return ctx.makeImage()
    }

    private static func rotateCGImage(_ cg: CGImage, degreesClockwise: Int) -> CGImage? {
        let w = CGFloat(cg.width)
        let h = CGFloat(cg.height)
        let swap = (degreesClockwise == 90 || degreesClockwise == 270)
        let outW = swap ? Int(h) : Int(w)
        let outH = swap ? Int(w) : Int(h)

        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
        guard let ctx = CGContext(
            data: nil,
            width: outW,
            height: outH,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else { return nil }

        ctx.translateBy(x: CGFloat(outW) / 2.0, y: CGFloat(outH) / 2.0)
        // CoreGraphics positive angle is counter-clockwise; clockwise = -radians
        let rad = -CGFloat(degreesClockwise) * .pi / 180.0
        ctx.rotate(by: rad)
        ctx.draw(cg, in: CGRect(x: -w / 2.0, y: -h / 2.0, width: w, height: h))
        return ctx.makeImage()
    }

    private static func cropSingleGlyph(from cg: CGImage, norm: NormalizedCrop) -> CGImage? {
        let imgW = CGFloat(cg.width)
        let imgH = CGFloat(cg.height)
        guard imgW > 4 && imgH > 4 else { return nil }

        let cx = max(0, min(1, norm.x)) * imgW
        let cy = max(0, min(1, norm.y)) * imgH
        let cw = max(0, min(1 - max(0, norm.x), norm.w)) * imgW
        let ch = max(0, min(1 - max(0, norm.y), norm.h)) * imgH
        guard cw >= 6 && ch >= 6 else { return nil }

        // Add subtle 4% margin so cursive stroke tips are not clipped
        let padX = cw * 0.04
        let padY = ch * 0.04
        let rx = max(0, (cx - padX).rounded(.down))
        let ry = max(0, (cy - padY).rounded(.down))
        let rw = min(imgW - rx, (cw + padX * 2).rounded(.up))
        let rh = min(imgH - ry, (ch + padY * 2).rounded(.up))
        guard rw >= 6 && rh >= 6 else { return nil }

        return cg.cropping(to: CGRect(x: rx, y: ry, width: rw, height: rh))
    }

    private static func encodePNG(cgImage: CGImage) -> Data? {
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(dest, cgImage, nil)
        guard CGImageDestinationFinalize(dest), out.length > 0 else { return nil }
        return out as Data
    }
}
