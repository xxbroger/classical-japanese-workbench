import AppKit
import Foundation

/// Native macOS service for crop-based Japanese manuscript OCR powered by
/// NDL Lab's `ndlkotenocr-lite` PARSeq ONNX recognizer (`parseq-ndl-32x384-tiny-10.onnx`).
/// Also stores user-verified `(crop.png, correctedText)` pairs in `training_corrections/`
/// for future Colab fine-tuning.
final class ParseqCropService {
    static let shared = ParseqCropService()

    private let workerQueue = DispatchQueue(label: "edu.berkeley.local.ClassicalJapaneseWorkbench.parseq", qos: .userInitiated)
    private let fileQueue = DispatchQueue(label: "edu.berkeley.local.ClassicalJapaneseWorkbench.corrections", qos: .utility)

    private var workerProcess: Process?
    private var workerStdin: FileHandle?
    private var workerStdout: FileHandle?
    private var stdoutRemainder = Data()

    private init() {}

    func locateWorkerScript() -> URL {
        return MetomService.shared.locateMetomDirectory().appendingPathComponent("parseq_crop_worker.py")
    }

    func isAvailable() -> Bool {
        guard let inst = KotenOCRService.shared.locateInstallation() else { return false }
        let fm = FileManager.default
        let modelPath = inst.srcDir.appendingPathComponent("model/parseq-ndl-32x384-tiny-10.onnx").path
        let yamlPath = inst.srcDir.appendingPathComponent("config/NDLmoji.yaml").path
        let workerPath = locateWorkerScript().path
        return fm.fileExists(atPath: modelPath)
            && fm.fileExists(atPath: yamlPath)
            && fm.fileExists(atPath: workerPath)
    }

    func status() -> [String: Any] {
        let avail = isAvailable()
        return [
            "available": avail,
            "savedCorrectionCount": savedCorrectionCount(),
            "correctionsDir": correctionsDirectoryURL().path,
            "message": avail
                ? "NDL古典籍 PARSeq ready (7,141 chars, Kuzushiji + Kaisho/Kanbun)"
                : "ndlkotenocr-lite PARSeq model not found"
        ]
    }

    func predictImage(at imageURL: URL, topK: Int = 6, orientation: String = "auto") throws -> [String: Any] {
        guard let inst = KotenOCRService.shared.locateInstallation(), isAvailable() else {
            return [
                "ok": false,
                "available": false,
                "error": "ndlkotenocr-lite PARSeq model not found."
            ]
        }

        var resp = try workerQueue.sync { () throws -> [String: Any] in
            try ensureWorkerRunningLocked(inst: inst, mockMode: false)
            return try sendWorkerRequestLocked([
                "imagePath": imageURL.path,
                "topK": max(1, min(12, topK)),
                "orientation": orientation
            ])
        }
        resp["available"] = true
        return resp
    }

    func shutdown() {
        workerQueue.sync {
            stopWorkerLocked()
        }
    }

    func runProtocolSelfTest() -> Bool {
        let workerPy = locateWorkerScript()
        guard FileManager.default.fileExists(atPath: workerPy.path) else { return false }
        return workerQueue.sync {
            do {
                stopWorkerLocked()
                try ensureWorkerRunningLocked(inst: nil, mockMode: true)
                let res = try sendWorkerRequestLocked(["imagePath": "/tmp/mock.png", "topK": 5])
                stopWorkerLocked()
                let ok = (res["ok"] as? Bool) == true
                let text = (res["text"] as? String) ?? ""
                return ok && !text.isEmpty
            } catch {
                stopWorkerLocked()
                return false
            }
        }
    }

    // MARK: - Passive Fine-Tuning Correction Collector

    func correctionsDirectoryURL() -> URL {
        let metomParent = MetomService.shared.locateMetomDirectory().deletingLastPathComponent()
        return metomParent.appendingPathComponent("training_corrections", isDirectory: true)
    }

    func savedCorrectionCount() -> Int {
        let labelsURL = correctionsDirectoryURL().appendingPathComponent("labels.jsonl")
        guard let content = try? String(contentsOf: labelsURL, encoding: .utf8) else { return 0 }
        return content.split(whereSeparator: \.isNewline).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.count
    }

    func saveCorrection(
        cropDataUrl: String,
        correctedText: String,
        parseqPred: String,
        metomTop: String,
        docTitle: String,
        witnessTitle: String,
        page: Int,
        orientation: String
    ) throws -> [String: Any] {
        let cleanText = correctedText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanText.isEmpty else {
            throw NSError(domain: "ParseqCropService", code: 20, userInfo: [NSLocalizedDescriptionKey: "Enter the corrected character(s) before saving."])
        }

        let b64 = cropDataUrl.replacingOccurrences(of: "data:image/png;base64,", with: "")
        guard let pngData = Data(base64Encoded: b64, options: .ignoreUnknownCharacters), !pngData.isEmpty else {
            throw NSError(domain: "ParseqCropService", code: 21, userInfo: [NSLocalizedDescriptionKey: "Crop image data is missing or invalid."])
        }

        return try fileQueue.sync {
            let fm = FileManager.default
            let baseDir = correctionsDirectoryURL()
            let cropsDir = baseDir.appendingPathComponent("crops", isDirectory: true)
            try fm.createDirectory(at: cropsDir, withIntermediateDirectories: true)

            let fmt = DateFormatter()
            fmt.locale = Locale(identifier: "en_US_POSIX")
            fmt.dateFormat = "yyyyMMdd_HHmmss"
            let ts = fmt.string(from: Date())
            let shortId = String(UUID().uuidString.prefix(6)).lowercased()
            let fileName = "crop_\(ts)_\(shortId).png"
            let cropURL = cropsDir.appendingPathComponent(fileName)
            try pngData.write(to: cropURL, options: .atomic)

            let isoFmt = ISO8601DateFormatter()
            let record: [String: Any] = [
                "image": "crops/\(fileName)",
                "text": cleanText,
                "parseq_pred": parseqPred,
                "metom_top": metomTop,
                "doc_title": docTitle,
                "witness_title": witnessTitle,
                "page": page,
                "orientation": orientation,
                "saved_at": isoFmt.string(from: Date())
            ]
            let lineData = try JSONSerialization.data(withJSONObject: record, options: [.sortedKeys])
            var entry = lineData
            entry.append(0x0A)

            let labelsURL = baseDir.appendingPathComponent("labels.jsonl")
            if fm.fileExists(atPath: labelsURL.path) {
                let handle = try FileHandle(forWritingTo: labelsURL)
                defer { try? handle.close() }
                try handle.seekToEnd()
                try handle.write(contentsOf: entry)
            } else {
                try entry.write(to: labelsURL, options: .atomic)
            }

            let count = savedCorrectionCount()
            return [
                "ok": true,
                "savedCount": count,
                "imagePath": cropURL.path,
                "dirPath": baseDir.path
            ]
        }
    }

    @discardableResult
    func revealCorrectionsFolderInFinder() -> Bool {
        let baseDir = correctionsDirectoryURL()
        try? FileManager.default.createDirectory(at: baseDir, withIntermediateDirectories: true)
        NSWorkspace.shared.open(baseDir)
        return true
    }

    // MARK: - Persistent Worker Management (on `workerQueue`)

    private func ensureWorkerRunningLocked(inst: KotenOCRService.Installation?, mockMode: Bool) throws {
        if let proc = workerProcess, proc.isRunning, workerStdin != nil, workerStdout != nil {
            return
        }
        stopWorkerLocked()

        let workerScript = locateWorkerScript()
        let pythonExec: URL
        var args: [String]
        if mockMode {
            pythonExec = URL(fileURLWithPath: "/usr/bin/python3")
            args = [workerScript.path, "--protocol-test"]
        } else if let inst = inst {
            pythonExec = inst.pythonURL
            args = [workerScript.path, "--ndl-src", inst.srcDir.path]
        } else {
            throw NSError(domain: "ParseqCropService", code: 10, userInfo: [NSLocalizedDescriptionKey: "ndlkotenocr-lite installation not found."])
        }

        let proc = Process()
        proc.executableURL = pythonExec
        proc.currentDirectoryURL = workerScript.deletingLastPathComponent()
        proc.arguments = args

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
            let errMsg = String(data: errData, encoding: .utf8) ?? "PARSeq worker failed to start"
            stopWorkerLocked()
            throw NSError(domain: "ParseqCropService", code: 11, userInfo: [NSLocalizedDescriptionKey: errMsg])
        }
    }

    private func sendWorkerRequestLocked(_ payload: [String: Any]) throws -> [String: Any] {
        guard let stdin = workerStdin else {
            throw NSError(domain: "ParseqCropService", code: 12, userInfo: [NSLocalizedDescriptionKey: "PARSeq worker stdin unavailable"])
        }
        let jsonData = try JSONSerialization.data(withJSONObject: payload)
        var lineData = jsonData
        lineData.append(0x0A)
        try stdin.write(contentsOf: lineData)

        guard let respLine = readLineFromWorkerLocked(),
              let obj = (try? JSONSerialization.jsonObject(with: respLine)) as? [String: Any] else {
            stopWorkerLocked()
            throw NSError(domain: "ParseqCropService", code: 13, userInfo: [NSLocalizedDescriptionKey: "Invalid response from PARSeq worker"])
        }
        if let ok = obj["ok"] as? Bool, !ok {
            let err = (obj["error"] as? String) ?? "PARSeq prediction failed"
            throw NSError(domain: "ParseqCropService", code: 14, userInfo: [NSLocalizedDescriptionKey: err])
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
}
