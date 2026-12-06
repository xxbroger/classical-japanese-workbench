import Foundation
import Security

/// Stores user API keys securely in the local macOS Keychain (never inside the `.app` bundle or plain-text files).
/// Falls back to isolated in-memory storage when `CJW_DATA_DIR` is set during automated `--self-test` runs.
final class KeychainManager {
    static let shared = KeychainManager()

    private let service = "edu.berkeley.local.ClassicalJapaneseWorkbench.ai-keys"
    private let lock = NSLock()
    private var testMemoryStore: [String: String] = [:]
    private var keyCache: [String: String?] = [:]
    private let isSelfTestMode: Bool

    private init() {
        let env = ProcessInfo.processInfo.environment["CJW_DATA_DIR"] ?? ""
        self.isSelfTestMode = !env.isEmpty || CommandLine.arguments.contains("--self-test")
    }

    func saveKey(_ key: String, for provider: String) -> Bool {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            return deleteKey(for: provider)
        }

        if isSelfTestMode {
            lock.lock()
            testMemoryStore[provider] = trimmed
            lock.unlock()
            return true
        }

        guard let data = trimmed.data(using: .utf8) else { return false }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: provider
        ]

        SecItemDelete(query as CFDictionary)

        var addQuery = query
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let status = SecItemAdd(addQuery as CFDictionary, nil)
        if status == errSecSuccess {
            lock.lock()
            keyCache[provider] = trimmed
            lock.unlock()
        }
        return status == errSecSuccess
    }

    func loadKey(for provider: String) -> String? {
        if isSelfTestMode {
            lock.lock()
            let val = testMemoryStore[provider]
            lock.unlock()
            return val
        }

        lock.lock()
        if let cached = keyCache[provider] {
            lock.unlock()
            return cached
        }
        lock.unlock()

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: provider,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]

        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess,
              let data = item as? Data,
              let str = String(data: data, encoding: .utf8),
              !str.isEmpty else {
            lock.lock()
            keyCache[provider] = nil
            lock.unlock()
            return nil
        }
        lock.lock()
        keyCache[provider] = str
        lock.unlock()
        return str
    }

    @discardableResult
    func deleteKey(for provider: String) -> Bool {
        if isSelfTestMode {
            lock.lock()
            testMemoryStore.removeValue(forKey: provider)
            lock.unlock()
            return true
        }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: provider
        ]
        let status = SecItemDelete(query as CFDictionary)
        lock.lock()
        keyCache[provider] = nil
        lock.unlock()
        return status == errSecSuccess || status == errSecItemNotFound
    }

    func maskedPreview(for provider: String) -> String {
        guard let key = loadKey(for: provider), !key.isEmpty else { return "" }
        if key.count <= 8 { return "••••••••" }
        let prefix = key.prefix(4)
        let suffix = key.suffix(4)
        return "\(prefix)••••\(suffix)"
    }
}
