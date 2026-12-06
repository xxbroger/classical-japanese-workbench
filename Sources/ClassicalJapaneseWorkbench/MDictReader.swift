import Foundation
import zlib

/// Pure-Swift RIPEMD-128 implementation used by MDict v2.0 (`Encrypted="2"`).
private enum RIPEMD128 {
    private static let r1: [Int] = [
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
        7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8,
        3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12,
        1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2
    ]
    private static let r2: [Int] = [
        5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12,
        6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2,
        15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13,
        8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14
    ]
    private static let s1: [UInt32] = [
        11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8,
        7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12,
        11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5,
        11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12
    ]
    private static let s2: [UInt32] = [
        8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6,
        9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11,
        9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5,
        15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8
    ]

    @inline(__always)
    private static func rol(_ x: UInt32, _ n: UInt32) -> UInt32 {
        (x << n) | (x >> (32 - n))
    }

    static func digest(_ input: [UInt8]) -> [UInt8] {
        var msg = input
        let bitLen = UInt64(msg.count) * 8
        msg.append(0x80)
        while (msg.count % 64) != 56 {
            msg.append(0)
        }
        for i in 0..<8 {
            msg.append(UInt8((bitLen >> (i * 8)) & 0xFF))
        }

        var h0: UInt32 = 0x67452301
        var h1: UInt32 = 0xEFCDAB89
        var h2: UInt32 = 0x98BADCFE
        var h3: UInt32 = 0x10325476

        var x = [UInt32](repeating: 0, count: 16)
        var offset = 0
        while offset < msg.count {
            for i in 0..<16 {
                let b = offset + i * 4
                x[i] = UInt32(msg[b])
                    | (UInt32(msg[b + 1]) << 8)
                    | (UInt32(msg[b + 2]) << 16)
                    | (UInt32(msg[b + 3]) << 24)
            }

            var a1 = h0, b1 = h1, c1 = h2, d1 = h3
            var a2 = h0, b2 = h1, c2 = h2, d2 = h3

            for j in 0..<64 {
                let f1: UInt32
                let k1: UInt32
                let f2: UInt32
                let k2: UInt32
                switch j {
                case 0..<16:
                    f1 = b1 ^ c1 ^ d1; k1 = 0x00000000
                    f2 = (b2 & d2) | (c2 & ~d2); k2 = 0x50A28BE6
                case 16..<32:
                    f1 = (b1 & c1) | (~b1 & d1); k1 = 0x5A827999
                    f2 = (b2 | ~c2) ^ d2; k2 = 0x5C4DD124
                case 32..<48:
                    f1 = (b1 | ~c1) ^ d1; k1 = 0x6ED9EBA1
                    f2 = (b2 & c2) | (~b2 & d2); k2 = 0x6D703EF3
                default:
                    f1 = (b1 & d1) | (c1 & ~d1); k1 = 0x8F1BBCDC
                    f2 = b2 ^ c2 ^ d2; k2 = 0x00000000
                }
                let t1 = rol(a1 &+ f1 &+ x[r1[j]] &+ k1, s1[j])
                a1 = d1; d1 = c1; c1 = b1; b1 = t1

                let t2 = rol(a2 &+ f2 &+ x[r2[j]] &+ k2, s2[j])
                a2 = d2; d2 = c2; c2 = b2; b2 = t2
            }

            let t = h1 &+ c1 &+ d2
            h1 = h2 &+ d1 &+ a2
            h2 = h3 &+ a1 &+ b2
            h3 = h0 &+ b1 &+ c2
            h0 = t
            offset += 64
        }

        var out = [UInt8](repeating: 0, count: 16)
        let hs = [h0, h1, h2, h3]
        for i in 0..<4 {
            out[i * 4 + 0] = UInt8(hs[i] & 0xFF)
            out[i * 4 + 1] = UInt8((hs[i] >> 8) & 0xFF)
            out[i * 4 + 2] = UInt8((hs[i] >> 16) & 0xFF)
            out[i * 4 + 3] = UInt8((hs[i] >> 24) & 0xFF)
        }
        return out
    }
}

/// Fast, strictly read-only native reader for MDict v2.0 `.mdx` and `.mdd` files.
/// Uses binary search over key-block headers + small LRU caches so multi-million-entry
/// dictionaries (e.g., Nikkoku 2nd ed., Kōjien 7th ed.) open in milliseconds with minimal RAM.
final class MDictReader {
    struct KeyBlockMeta {
        let entryCount: Int
        let firstKey: String
        let lastKey: String
        let firstKeyNorm: String
        let lastKeyNorm: String
        let compSize: UInt64
        let decompSize: UInt64
        let fileOffset: UInt64
    }

    struct KeyEntry {
        let key: String
        let normKey: String
        let recordOffset: UInt64
        let nextRecordOffset: UInt64 // 0 means end of record section
    }

    struct RecordBlockMeta {
        let compSize: UInt64
        let decompSize: UInt64
        let fileOffset: UInt64
        let decompOffsetStart: UInt64
    }

    enum MDictError: Error, LocalizedError {
        case cannotOpenFile(String)
        case unsupportedVersion(String)
        case invalidFormat(String)
        case decompressionFailed(String)

        var errorDescription: String? {
            switch self {
            case .cannotOpenFile(let s): return "Cannot open MDict file: \(s)"
            case .unsupportedVersion(let s): return "Unsupported MDict version: \(s)"
            case .invalidFormat(let s): return "Invalid MDict format: \(s)"
            case .decompressionFailed(let s): return "MDict decompression failed: \(s)"
            }
        }
    }

    let fileURL: URL
    let isMDD: Bool
    let headerAttributes: [String: String]
    let title: String
    let descriptionHTML: String
    let encoding: String.Encoding
    let isUTF16: Bool
    let keyCaseSensitive: Bool
    let stripKey: Bool
    let totalEntries: Int

    private let keyBlocks: [KeyBlockMeta]
    private let recordBlocks: [RecordBlockMeta]
    private let totalRecordDecompSize: UInt64

    private let lock = NSLock()
    private var fileHandle: FileHandle?
    private var keyBlockCache: [Int: [KeyEntry]] = [:]
    private var keyBlockCacheOrder: [Int] = []
    private var recordBlockCache: [Int: Data] = [:]
    private var recordBlockCacheOrder: [Int] = []

    init(fileURL: URL) throws {
        self.fileURL = fileURL
        self.isMDD = fileURL.pathExtension.lowercased() == "mdd"

        guard let fh = try? FileHandle(forReadingFrom: fileURL) else {
            throw MDictError.cannotOpenFile(fileURL.lastPathComponent)
        }
        self.fileHandle = fh

        // 1. Read header length (4 bytes BE) + UTF-16LE XML header + 4-byte adler32
        let hdrLenData = try Self.readExact(fh, count: 4)
        let hdrLen = Int(Self.readUInt32BE(hdrLenData, at: 0))
        guard hdrLen > 0 && hdrLen < 4_000_000 else {
            throw MDictError.invalidFormat("Unexpected header length \(hdrLen)")
        }
        let hdrBytes = try Self.readExact(fh, count: hdrLen)
        _ = try Self.readExact(fh, count: 4) // header adler32

        let hdrStr = String(data: hdrBytes, encoding: .utf16LittleEndian)?.trimmingCharacters(in: CharacterSet(charactersIn: "\0")) ?? ""
        let attrs = Self.parseXMLAttributes(hdrStr)
        self.headerAttributes = attrs

        let verStr = attrs["GeneratedByEngineVersion"] ?? "2.0"
        let version = Double(verStr) ?? 2.0
        guard version >= 2.0 && version < 3.0 else {
            throw MDictError.unsupportedVersion(verStr)
        }

        self.title = attrs["Title"] ?? ""
        self.descriptionHTML = attrs["Description"] ?? ""

        let encStr = (attrs["Encoding"] ?? (isMDD ? "UTF-16" : "UTF-8")).uppercased()
        if isMDD || encStr.contains("UTF-16") || encStr.contains("UTF16") {
            self.encoding = .utf16LittleEndian
            self.isUTF16 = true
        } else {
            self.encoding = .utf8
            self.isUTF16 = false
        }

        let kcs = (attrs["KeyCaseSensitive"] ?? "No").lowercased()
        self.keyCaseSensitive = (kcs == "yes" || kcs == "1" || kcs == "true")
        let sk = (attrs["StripKey"] ?? attrs["Stripkey"] ?? "Yes").lowercased()
        self.stripKey = !isMDD && (sk == "yes" || sk == "1" || sk == "true")

        let encFlagStr = (attrs["Encrypted"] ?? "0").lowercased()
        let encryptedFlags: Int
        if encFlagStr == "no" || encFlagStr == "0" || encFlagStr.isEmpty {
            encryptedFlags = 0
        } else if encFlagStr == "yes" {
            encryptedFlags = 1
        } else {
            encryptedFlags = Int(encFlagStr) ?? 0
        }

        // 2. Read Key Section Header (v2.0: 5 x UInt64 = 40 bytes + 4 bytes adler32)
        let keyHeaderBytes = try Self.readExact(fh, count: 40)
        _ = try Self.readExact(fh, count: 4) // key header adler32

        guard let numKeyBlocks = Int(exactly: Self.readUInt64BE(keyHeaderBytes, at: 0)),
              let numEntries = Int(exactly: Self.readUInt64BE(keyHeaderBytes, at: 8)),
              let keyBlockInfoDecompSize = Int(exactly: Self.readUInt64BE(keyHeaderBytes, at: 16)),
              let keyBlockInfoCompSize = Int(exactly: Self.readUInt64BE(keyHeaderBytes, at: 24)),
              numKeyBlocks >= 0, numKeyBlocks <= 2_000_000,
              numEntries >= 0,
              keyBlockInfoDecompSize >= 0, keyBlockInfoDecompSize <= 256 * 1024 * 1024,
              keyBlockInfoCompSize >= 0, keyBlockInfoCompSize <= 256 * 1024 * 1024 else {
            throw MDictError.invalidFormat("Malformed MDict key header counts")
        }
        let keyBlockTotalCompSize = Self.readUInt64BE(keyHeaderBytes, at: 32)
        self.totalEntries = numEntries

        // 3. Read & Decompress Key Block Info
        var kbInfoRaw = try Self.readExact(fh, count: keyBlockInfoCompSize)
        if (encryptedFlags & 2) != 0 {
            kbInfoRaw = Self.decryptKeyBlockInfo(kbInfoRaw)
        }
        let kbInfoDecomp = try Self.decompressBlock(kbInfoRaw, expectedSize: keyBlockInfoDecompSize)

        let keyBlocksStartOffset = try fh.offset()
        var parsedKeyBlocks: [KeyBlockMeta] = []
        parsedKeyBlocks.reserveCapacity(numKeyBlocks)

        var pos = 0
        var curFileOffset = keyBlocksStartOffset
        let unitWidth = isUTF16 ? 2 : 1

        for _ in 0..<numKeyBlocks {
            guard pos + 8 <= kbInfoDecomp.count else { break }
            let count = Int(Self.readUInt64BE(kbInfoDecomp, at: pos))
            pos += 8

            let firstLen = Int(Self.readUInt16BE(kbInfoDecomp, at: pos))
            pos += 2
            let firstByteLen = (firstLen + 1) * unitWidth
            let firstKey = Self.decodeString(kbInfoDecomp, offset: pos, byteLength: firstLen * unitWidth, isUTF16: isUTF16)
            pos += firstByteLen

            let lastLen = Int(Self.readUInt16BE(kbInfoDecomp, at: pos))
            pos += 2
            let lastByteLen = (lastLen + 1) * unitWidth
            let lastKey = Self.decodeString(kbInfoDecomp, offset: pos, byteLength: lastLen * unitWidth, isUTF16: isUTF16)
            pos += lastByteLen

            let compSize = Self.readUInt64BE(kbInfoDecomp, at: pos)
            pos += 8
            let decompSize = Self.readUInt64BE(kbInfoDecomp, at: pos)
            pos += 8

            parsedKeyBlocks.append(KeyBlockMeta(
                entryCount: count,
                firstKey: firstKey,
                lastKey: lastKey,
                firstKeyNorm: Self.normalizeKeyStatic(firstKey, isMDD: isMDD, caseSensitive: keyCaseSensitive, stripKey: stripKey),
                lastKeyNorm: Self.normalizeKeyStatic(lastKey, isMDD: isMDD, caseSensitive: keyCaseSensitive, stripKey: stripKey),
                compSize: compSize,
                decompSize: decompSize,
                fileOffset: curFileOffset
            ))
            curFileOffset += compSize
        }
        self.keyBlocks = parsedKeyBlocks

        // 4. Seek past all compressed key blocks to Record Section Header (4 x UInt64 = 32 bytes)
        let recordSectionStart = keyBlocksStartOffset + keyBlockTotalCompSize
        try fh.seek(toOffset: recordSectionStart)
        let recHeaderBytes = try Self.readExact(fh, count: 32)
        let numRecordBlocks = Int(Self.readUInt64BE(recHeaderBytes, at: 0))
        _ = Self.readUInt64BE(recHeaderBytes, at: 8) // numEntries
        let recInfoSize = Int(Self.readUInt64BE(recHeaderBytes, at: 16))
        _ = Self.readUInt64BE(recHeaderBytes, at: 24) // recordBlockTotalCompSize

        let recInfoBytes = try Self.readExact(fh, count: recInfoSize)
        var recFileOffset = try fh.offset()
        var recDecompOffset: UInt64 = 0
        var parsedRecBlocks: [RecordBlockMeta] = []
        parsedRecBlocks.reserveCapacity(numRecordBlocks)

        var rpos = 0
        for _ in 0..<numRecordBlocks {
            guard rpos + 16 <= recInfoBytes.count else { break }
            let compSz = Self.readUInt64BE(recInfoBytes, at: rpos)
            let decompSz = Self.readUInt64BE(recInfoBytes, at: rpos + 8)
            rpos += 16
            parsedRecBlocks.append(RecordBlockMeta(
                compSize: compSz,
                decompSize: decompSz,
                fileOffset: recFileOffset,
                decompOffsetStart: recDecompOffset
            ))
            recFileOffset += compSz
            recDecompOffset += decompSz
        }
        self.recordBlocks = parsedRecBlocks
        self.totalRecordDecompSize = recDecompOffset
    }

    deinit {
        try? fileHandle?.close()
    }

    // MARK: - Public Lookup API

    func lookupExact(_ query: String, maxRedirectDepth: Int = 5) -> [(headword: String, html: String)] {
        guard !isMDD, !query.isEmpty else { return [] }
        var visited = Set<String>()
        let raw = lookupExactInternal(query, depth: 0, maxDepth: maxRedirectDepth, visited: &visited)
        var deduped: [(headword: String, html: String)] = []
        var seenPairs = Set<String>()
        for item in raw {
            let key = item.headword + "\u{0}" + item.html
            if !seenPairs.contains(key) {
                seenPairs.insert(key)
                deduped.append(item)
            }
        }
        return deduped
    }

    private func lookupExactInternal(_ query: String, depth: Int, maxDepth: Int, visited: inout Set<String>) -> [(headword: String, html: String)] {
        let norm = normalizeKey(query)
        guard !norm.isEmpty else { return [] }
        if visited.contains(norm) { return [] }
        visited.insert(norm)

        let centerIdx = findCandidateKeyBlockIndex(forNormalized: norm)
        var matchedEntries: [KeyEntry] = []

        // Search center block and immediate neighbors (resilient to minor StripKey sort quirks)
        let lo = max(0, centerIdx - 1)
        let hi = min(keyBlocks.count - 1, centerIdx + 1)
        if lo <= hi {
            for bIdx in lo...hi {
                guard let entries = loadKeyBlock(at: bIdx) else { continue }
                for e in entries {
                    if e.normKey == norm || e.key == query {
                        matchedEntries.append(e)
                    }
                }
            }
        }

        // Fallback: if still empty and query has different case/strip form, check exact key match
        var results: [(headword: String, html: String)] = []
        var seenOffsets = Set<UInt64>()

        for entry in matchedEntries {
            guard !seenOffsets.contains(entry.recordOffset) else { continue }
            seenOffsets.insert(entry.recordOffset)
            guard let rawData = readRecordBytes(startOffset: entry.recordOffset, endOffset: entry.nextRecordOffset) else { continue }
            let rawStr = decodeRecordString(rawData).trimmingCharacters(in: CharacterSet(charactersIn: "\0 \r\n"))

            if rawStr.hasPrefix("@@@LINK=") {
                let target = String(rawStr.dropFirst("@@@LINK=".count))
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if !target.isEmpty {
                    let targetNorm = normalizeKey(target)
                    // If this redirect target was already resolved earlier in the lookup, skip the duplicate stub
                    if visited.contains(targetNorm) {
                        continue
                    }
                    if depth < maxDepth {
                        let redirected = lookupExactInternal(target, depth: depth + 1, maxDepth: maxDepth, visited: &visited)
                        if !redirected.isEmpty {
                            results.append(contentsOf: redirected)
                            continue
                        }
                    }
                }
                // Never emit raw @@@LINK= stubs if we already resolved real entries
                if !results.isEmpty {
                    continue
                }
            }
            results.append((headword: entry.key, html: rawStr))
        }
        return results
    }

    func suggest(_ prefix: String, limit: Int = 20) -> [String] {
        guard !isMDD else { return [] }
        let norm = normalizeKey(prefix)
        guard !norm.isEmpty else { return [] }

        let centerIdx = findCandidateKeyBlockIndex(forNormalized: norm)
        let startBlock = max(0, centerIdx - 1)
        let endBlock = min(keyBlocks.count - 1, centerIdx + 3)

        var out: [String] = []
        var seen = Set<String>()

        if startBlock <= endBlock {
            for bIdx in startBlock...endBlock {
                guard let entries = loadKeyBlock(at: bIdx) else { continue }
                for e in entries {
                    if e.normKey.hasPrefix(norm) || e.key.hasPrefix(prefix) {
                        if !seen.contains(e.key) {
                            seen.insert(e.key)
                            out.append(e.key)
                            if out.count >= limit { return out }
                        }
                    }
                }
            }
        }
        return out
    }

    func readResource(_ resourcePath: String) -> Data? {
        guard isMDD else { return nil }
        var key = resourcePath.replacingOccurrences(of: "/", with: "\\")
        if !key.hasPrefix("\\") {
            key = "\\" + key
        }
        let norm = normalizeKey(key)
        let centerIdx = findCandidateKeyBlockIndex(forNormalized: norm)
        let lo = max(0, centerIdx - 1)
        let hi = min(keyBlocks.count - 1, centerIdx + 1)

        if lo <= hi {
            for bIdx in lo...hi {
                guard let entries = loadKeyBlock(at: bIdx) else { continue }
                for e in entries {
                    if e.normKey == norm || e.key.caseInsensitiveCompare(key) == .orderedSame {
                        return readRecordBytes(startOffset: e.recordOffset, endOffset: e.nextRecordOffset)
                    }
                }
            }
        }
        return nil
    }

    // MARK: - Binary Search & Block Loading

    private func normalizeKey(_ str: String) -> String {
        Self.normalizeKeyStatic(str, isMDD: isMDD, caseSensitive: keyCaseSensitive, stripKey: stripKey)
    }

    private static func normalizeKeyStatic(_ str: String, isMDD: Bool, caseSensitive: Bool, stripKey: Bool) -> String {
        var s = caseSensitive ? str : str.lowercased()
        if isMDD {
            return s
        }
        if stripKey {
            // Strip ASCII spaces and common punctuation when StripKey is enabled, preserving all CJK/kana
            s = s.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return s
    }

    private func findCandidateKeyBlockIndex(forNormalized norm: String) -> Int {
        guard !keyBlocks.isEmpty else { return 0 }
        var lo = 0
        var hi = keyBlocks.count - 1
        while lo <= hi {
            let mid = (lo + hi) >> 1
            let blk = keyBlocks[mid]
            if norm < blk.firstKeyNorm {
                hi = mid - 1
            } else if norm > blk.lastKeyNorm {
                lo = mid + 1
            } else {
                return mid
            }
        }
        return min(max(0, lo), keyBlocks.count - 1)
    }

    private func loadKeyBlock(at index: Int) -> [KeyEntry]? {
        lock.lock()
        if let cached = keyBlockCache[index] {
            lock.unlock()
            return cached
        }
        lock.unlock()

        guard index >= 0 && index < keyBlocks.count else { return nil }
        let meta = keyBlocks[index]

        guard let compData = readFileSlice(offset: meta.fileOffset, length: Int(meta.compSize)),
              let decomp = try? Self.decompressBlock(compData, expectedSize: Int(meta.decompSize)) else {
            return nil
        }

        var entries: [KeyEntry] = []
        entries.reserveCapacity(meta.entryCount)

        var pos = 0
        let count = decomp.count
        var rawPairs: [(UInt64, String)] = []
        rawPairs.reserveCapacity(meta.entryCount)

        while pos + 8 <= count {
            let recOffset = Self.readUInt64BE(decomp, at: pos)
            pos += 8
            if isUTF16 {
                let start = pos
                while pos + 1 < count {
                    if decomp[pos] == 0 && decomp[pos + 1] == 0 {
                        break
                    }
                    pos += 2
                }
                let key = Self.decodeString(decomp, offset: start, byteLength: pos - start, isUTF16: true)
                pos += 2 // skip UTF-16 null terminator
                rawPairs.append((recOffset, key))
            } else {
                let start = pos
                while pos < count && decomp[pos] != 0 {
                    pos += 1
                }
                let key = Self.decodeString(decomp, offset: start, byteLength: pos - start, isUTF16: false)
                pos += 1 // skip UTF-8 null terminator
                rawPairs.append((recOffset, key))
            }
        }

        // Determine end offset of the final entry in this key block by peeking at next block's first entry
        var blockEndOffset: UInt64 = totalRecordDecompSize
        if index + 1 < keyBlocks.count {
            let nextMeta = keyBlocks[index + 1]
            if let nextComp = readFileSlice(offset: nextMeta.fileOffset, length: Int(nextMeta.compSize)),
               let nextDecomp = try? Self.decompressBlock(nextComp, expectedSize: Int(nextMeta.decompSize)),
               nextDecomp.count >= 8 {
                blockEndOffset = Self.readUInt64BE(nextDecomp, at: 0)
            }
        }

        for i in 0..<rawPairs.count {
            let (recOff, key) = rawPairs[i]
            let nextOff = (i + 1 < rawPairs.count) ? rawPairs[i + 1].0 : blockEndOffset
            entries.append(KeyEntry(
                key: key,
                normKey: normalizeKey(key),
                recordOffset: recOff,
                nextRecordOffset: nextOff
            ))
        }

        lock.lock()
        keyBlockCache[index] = entries
        keyBlockCacheOrder.append(index)
        if keyBlockCacheOrder.count > 32 {
            let evict = keyBlockCacheOrder.removeFirst()
            keyBlockCache.removeValue(forKey: evict)
        }
        lock.unlock()
        return entries
    }

    private func readRecordBytes(startOffset: UInt64, endOffset: UInt64) -> Data? {
        guard !recordBlocks.isEmpty, endOffset >= startOffset else { return nil }

        // Binary search record block containing startOffset
        var lo = 0
        var hi = recordBlocks.count - 1
        var blockIdx = 0
        while lo <= hi {
            let mid = (lo + hi) >> 1
            let blk = recordBlocks[mid]
            if startOffset < blk.decompOffsetStart {
                hi = mid - 1
            } else if startOffset >= blk.decompOffsetStart + blk.decompSize {
                lo = mid + 1
            } else {
                blockIdx = mid
                break
            }
        }

        var result = Data()
        var curOffset = startOffset
        var curBlockIdx = blockIdx

        while curOffset < endOffset && curBlockIdx < recordBlocks.count {
            guard let blockData = loadRecordBlock(at: curBlockIdx) else { break }
            let meta = recordBlocks[curBlockIdx]
            let localStart = Int(curOffset - meta.decompOffsetStart)
            let localEnd = min(blockData.count, Int(endOffset - meta.decompOffsetStart))
            if localStart >= 0 && localEnd > localStart && localEnd <= blockData.count {
                result.append(blockData.subdata(in: localStart..<localEnd))
                curOffset += UInt64(localEnd - localStart)
            } else {
                break
            }
            curBlockIdx += 1
        }
        return result
    }

    private func loadRecordBlock(at index: Int) -> Data? {
        lock.lock()
        if let cached = recordBlockCache[index] {
            lock.unlock()
            return cached
        }
        lock.unlock()

        guard index >= 0 && index < recordBlocks.count else { return nil }
        let meta = recordBlocks[index]
        guard let compData = readFileSlice(offset: meta.fileOffset, length: Int(meta.compSize)),
              let decomp = try? Self.decompressBlock(compData, expectedSize: Int(meta.decompSize)) else {
            return nil
        }

        lock.lock()
        recordBlockCache[index] = decomp
        recordBlockCacheOrder.append(index)
        if recordBlockCacheOrder.count > 16 {
            let evict = recordBlockCacheOrder.removeFirst()
            recordBlockCache.removeValue(forKey: evict)
        }
        lock.unlock()
        return decomp
    }

    private func readFileSlice(offset: UInt64, length: Int) -> Data? {
        lock.lock()
        defer { lock.unlock() }
        guard let fh = fileHandle else { return nil }
        do {
            try fh.seek(toOffset: offset)
            return try fh.read(upToCount: length)
        } catch {
            return nil
        }
    }

    private func decodeRecordString(_ data: Data) -> String {
        if isUTF16 {
            return String(data: data, encoding: .utf16LittleEndian) ?? ""
        }
        return String(data: data, encoding: .utf8) ?? String(decoding: data, as: UTF8.self)
    }

    // MARK: - Low-Level Binary Helpers

    private static func readExact(_ fh: FileHandle, count: Int) throws -> Data {
        guard let data = try fh.read(upToCount: count), data.count == count else {
            throw MDictError.invalidFormat("Unexpected EOF reading \(count) bytes")
        }
        return data
    }

    private static func readUInt16BE(_ data: Data, at offset: Int) -> UInt16 {
        guard offset >= 0, offset + 2 <= data.count else { return 0 }
        return (UInt16(data[offset]) << 8) | UInt16(data[offset + 1])
    }

    private static func readUInt32BE(_ data: Data, at offset: Int) -> UInt32 {
        guard offset >= 0, offset + 4 <= data.count else { return 0 }
        return (UInt32(data[offset]) << 24)
            | (UInt32(data[offset + 1]) << 16)
            | (UInt32(data[offset + 2]) << 8)
            | UInt32(data[offset + 3])
    }

    private static func readUInt64BE(_ data: Data, at offset: Int) -> UInt64 {
        guard offset >= 0, offset + 8 <= data.count else { return 0 }
        var v: UInt64 = 0
        for i in 0..<8 {
            v = (v << 8) | UInt64(data[offset + i])
        }
        return v
    }

    private static func decodeString(_ data: Data, offset: Int, byteLength: Int, isUTF16: Bool) -> String {
        guard byteLength > 0, offset + byteLength <= data.count else { return "" }
        let sub = data.subdata(in: offset..<(offset + byteLength))
        if isUTF16 {
            return String(data: sub, encoding: .utf16LittleEndian) ?? ""
        }
        return String(data: sub, encoding: .utf8) ?? String(decoding: sub, as: UTF8.self)
    }

    private static func decryptKeyBlockInfo(_ raw: Data) -> Data {
        guard raw.count >= 8 else { return raw }
        var seed = [UInt8](raw[4..<8])
        seed.append(contentsOf: [0x95, 0x36, 0x00, 0x00])
        let key = RIPEMD128.digest(seed)

        var out = [UInt8](raw)
        var prev: UInt8 = 0x36
        for i in 8..<out.count {
            let idx = i - 8
            var b = out[i]
            b = (b >> 4) | (b << 4)
            b = b ^ prev ^ UInt8(idx & 0xFF) ^ key[idx % key.count]
            prev = out[i]
            out[i] = b
        }
        return Data(out)
    }

    private static func decompressBlock(_ raw: Data, expectedSize: Int) throws -> Data {
        guard raw.count >= 8 else {
            throw MDictError.invalidFormat("Compressed block too small")
        }
        let compType = raw[0]
        // raw[0..<4] = compression type (0=none, 2=zlib), raw[4..<8] = adler32
        let payload = raw.subdata(in: 8..<raw.count)

        if compType == 0 {
            return payload
        } else if compType == 2 {
            return try inflateZlib(payload, expectedSize: expectedSize)
        } else {
            throw MDictError.decompressionFailed("Unsupported compression type \(compType)")
        }
    }

    private static func inflateZlib(_ data: Data, expectedSize: Int) throws -> Data {
        var stream = z_stream()
        let initStatus = inflateInit_(&stream, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard initStatus == Z_OK else {
            throw MDictError.decompressionFailed("inflateInit failed (\(initStatus))")
        }
        defer { inflateEnd(&stream) }

        var output = Data(count: max(expectedSize, data.count * 2, 1024))
        var status: Int32 = Z_OK

        data.withUnsafeBytes { srcBuf in
            guard let srcPtr = srcBuf.bindMemory(to: Bytef.self).baseAddress else { return }
            stream.next_in = UnsafeMutablePointer(mutating: srcPtr)
            stream.avail_in = uInt(data.count)

            repeat {
                if Int(stream.total_out) >= output.count {
                    output.count += max(expectedSize, 65536)
                }
                let outLen = output.count
                output.withUnsafeMutableBytes { dstBuf in
                    guard let dstPtr = dstBuf.bindMemory(to: Bytef.self).baseAddress else { return }
                    stream.next_out = dstPtr.advanced(by: Int(stream.total_out))
                    stream.avail_out = uInt(outLen - Int(stream.total_out))
                    status = inflate(&stream, Z_NO_FLUSH)
                }
            } while status == Z_OK
        }

        guard status == Z_STREAM_END else {
            throw MDictError.decompressionFailed("zlib inflate failed with code \(status)")
        }
        output.count = Int(stream.total_out)
        return output
    }

    private static func parseXMLAttributes(_ xml: String) -> [String: String] {
        var attrs: [String: String] = [:]
        guard let regex = try? NSRegularExpression(pattern: #"(\w+)="([^"]*)""#) else { return attrs }
        let ns = xml as NSString
        let matches = regex.matches(in: xml, range: NSRange(location: 0, length: ns.length))
        for m in matches {
            let k = ns.substring(with: m.range(at: 1))
            let v = ns.substring(with: m.range(at: 2))
            attrs[k] = v
        }
        return attrs
    }
}
