import Foundation

/// Multi-provider native HTTPS AI client supporting Google Gemini, Anthropic Claude, OpenAI,
/// OpenRouter, DeepSeek, xAI Grok, and Custom / Local Ollama endpoints.
final class AIService {
    static let shared = AIService()

    struct ProviderDescriptor {
        let id: String
        let name: String
        let requiresKey: Bool
        let defaultModel: String
        let presetModels: [String]
        let defaultBaseURL: String
        let supportsVision: Bool
    }

    struct ChatImage {
        let mimeType: String
        let base64Data: String
    }

    struct ChatMessage {
        let role: String // "user" | "assistant"
        let text: String
        let images: [ChatImage]
    }

    struct SavedAIConfig: Codable {
        var activeProvider: String
        var selectedModels: [String: String]
        var customBaseURL: String
        var antigravityPath: String?
        var claudeCodePath: String?
    }

    enum AIError: Error, LocalizedError {
        case missingAPIKey(String)
        case invalidEndpoint(String)
        case httpError(Int, String)
        case emptyResponse(String)
        case cancelled

        var errorDescription: String? {
            switch self {
            case .missingAPIKey(let name):
                return "No API key configured for \(name). Open Settings (⌘,) → AI Providers to enter your key."
            case .invalidEndpoint(let url):
                return "Invalid API endpoint URL: \(url)"
            case .httpError(let code, let detail):
                return "API error (HTTP \(code)): \(detail)"
            case .emptyResponse(let detail):
                return "Empty response from AI provider: \(detail)"
            case .cancelled:
                return "Stopped by user."
            }
        }
    }

    static let providers: [ProviderDescriptor] = [
        ProviderDescriptor(
            id: "gemini",
            name: "Google Gemini",
            requiresKey: true,
            defaultModel: "gemini-3.6-flash",
            presetModels: [
                "gemini-3.8-flash",
                "gemini-3.6-flash",
                "gemini-3.5-flash-lite",
                "gemini-2.5-pro",
                "gemini-2.5-flash"
            ],
            defaultBaseURL: "https://generativelanguage.googleapis.com/v1beta",
            supportsVision: true
        ),
        ProviderDescriptor(
            id: "antigravity",
            name: "Google Antigravity (Local agy CLI)",
            requiresKey: false,
            defaultModel: "gemini-4-neon-medium",
            presetModels: [
                "gemini-4-neon-medium",
                "gemini-4-neon-low",
                "gemini-4-neon-high",
                "gemini-4-neon-xhigh",
                "gemini-4-hydrogen-medium",
                "gemini-4-hydrogen-low",
                "gemini-4-hydrogen-high",
                "gemini-4-carbon-medium",
                "gemini-4-carbon-high",
                "gemini-3.8-flash-high",
                "gemini-3.8-flash-medium",
                "gemini-4-argon-high",
                "claude-opus-5-5-high",
                "claude-sonnet-5-5-high",
                "gemini-pro-orchestrator",
                "auto"
            ],
            defaultBaseURL: "",
            supportsVision: true
        ),
        ProviderDescriptor(
            id: "claude_code",
            name: "Claude Code (Local claude CLI)",
            requiresKey: false,
            defaultModel: "sonnet",
            presetModels: [
                "sonnet",
                "opus",
                "haiku",
                "claude-opus-5-5",
                "claude-sonnet-5-5",
                "claude-haiku-5-5",
                "claude-fable-5-2",
                "default"
            ],
            defaultBaseURL: "",
            supportsVision: true
        ),
        ProviderDescriptor(
            id: "anthropic",
            name: "Anthropic Claude",
            requiresKey: true,
            defaultModel: "claude-sonnet-5-5",
            presetModels: [
                "claude-sonnet-5-5",
                "claude-opus-5-5",
                "claude-opus-4-6",
                "claude-haiku-4-5-20251001"
            ],
            defaultBaseURL: "https://api.anthropic.com/v1",
            supportsVision: true
        ),
        ProviderDescriptor(
            id: "openai",
            name: "OpenAI",
            requiresKey: true,
            defaultModel: "gpt-6.2-sol",
            presetModels: [
                "gpt-6.2-astra",
                "gpt-6.2-sol",
                "gpt-5",
                "gpt-4.1",
                "gpt-4.1-mini"
            ],
            defaultBaseURL: "https://api.openai.com/v1",
            supportsVision: true
        ),
        ProviderDescriptor(
            id: "openrouter",
            name: "OpenRouter",
            requiresKey: true,
            defaultModel: "anthropic/claude-sonnet-5.5",
            presetModels: [
                "anthropic/claude-sonnet-5.5",
                "google/gemini-3.6-flash",
                "openai/gpt-6.2-sol",
                "deepseek/deepseek-flash"
            ],
            defaultBaseURL: "https://openrouter.ai/api/v1",
            supportsVision: true
        ),
        ProviderDescriptor(
            id: "deepseek",
            name: "DeepSeek",
            requiresKey: true,
            defaultModel: "deepseek-flash",
            presetModels: [
                "deepseek-flash"
            ],
            defaultBaseURL: "https://api.deepseek.com",
            supportsVision: false
        ),
        ProviderDescriptor(
            id: "xai",
            name: "xAI Grok",
            requiresKey: true,
            defaultModel: "grok-4.7",
            presetModels: [
                "grok-4.7",
                "grok-4.6"
            ],
            defaultBaseURL: "https://api.x.ai/v1",
            supportsVision: true
        ),
        ProviderDescriptor(
            id: "custom",
            name: "Custom / Ollama (OpenAI-Compatible)",
            requiresKey: false,
            defaultModel: "qwen2.5:14b",
            presetModels: [
                "qwen2.5:14b",
                "llama3.3:latest",
                "gemma3:27b"
            ],
            defaultBaseURL: "http://localhost:11434/v1",
            supportsVision: true
        )
    ]

    private let lock = NSLock()
    private let configURL: URL
    private var config: SavedAIConfig
    private let session: URLSession
    private var activeCancelHandlers: [String: () -> Void] = [:]

    private func registerCancelHandler(_ id: String, _ handler: @escaping () -> Void) {
        lock.lock()
        activeCancelHandlers[id] = handler
        lock.unlock()
    }

    private func unregisterCancelHandler(_ id: String) {
        lock.lock()
        activeCancelHandlers.removeValue(forKey: id)
        lock.unlock()
    }

    func cancelAllActiveRequests() {
        lock.lock()
        let handlers = Array(activeCancelHandlers.values)
        activeCancelHandlers.removeAll()
        lock.unlock()
        for h in handlers { h() }
    }

    private init() {
        let base = StorageManager.shared.baseDirectoryURL
        self.configURL = base.appendingPathComponent("ai_config.json")

        let urlConfig = URLSessionConfiguration.ephemeral
        urlConfig.timeoutIntervalForRequest = 150
        urlConfig.timeoutIntervalForResource = 240
        self.session = URLSession(configuration: urlConfig)

        if let data = try? Data(contentsOf: configURL),
           let decoded = try? JSONDecoder().decode(SavedAIConfig.self, from: data) {
            self.config = decoded
        } else {
            var defaults: [String: String] = [:]
            for p in Self.providers {
                defaults[p.id] = p.defaultModel
            }
            self.config = SavedAIConfig(
                activeProvider: "gemini",
                selectedModels: defaults,
                customBaseURL: "http://localhost:11434/v1",
                antigravityPath: nil,
                claudeCodePath: nil
            )
            saveConfigLocked()
        }
    }

    // MARK: - Claude Code CLI (claude) Discovery

    private var claudeBinaryCache: [String: String] = [:]

    /// Finds the standalone Claude Code CLI. The copy bundled inside the Claude desktop app is
    /// deliberately not used: it has no sign-in of its own outside the desktop app.
    func resolveClaudeCodeBinary(customPath: String?) -> String? {
        let fm = FileManager.default
        let trimmedCustom = (customPath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let cacheKey = trimmedCustom.isEmpty ? "__auto__" : trimmedCustom
        lock.lock()
        if let cached = claudeBinaryCache[cacheKey] {
            lock.unlock()
            return cached.isEmpty ? nil : cached
        }
        lock.unlock()

        var resolved: String? = nil
        if !trimmedCustom.isEmpty {
            let expanded = (trimmedCustom as NSString).expandingTildeInPath
            if fm.isExecutableFile(atPath: expanded) {
                resolved = expanded
            }
        }

        if resolved == nil {
            let home = fm.homeDirectoryForCurrentUser.path
            let candidates = [
                "\(home)/.local/bin/claude",
                "\(home)/.claude/local/claude",
                "/opt/homebrew/bin/claude",
                "/usr/local/bin/claude",
                "\(home)/.npm-global/bin/claude",
                "\(home)/.bun/bin/claude",
                "\(home)/.volta/bin/claude"
            ]
            for c in candidates where fm.isExecutableFile(atPath: c) {
                resolved = c
                break
            }
        }

        if resolved == nil {
            let probe = Process()
            probe.executableURL = URL(fileURLWithPath: "/bin/zsh")
            probe.arguments = ["-lc", "command -v claude"]
            let outPipe = Pipe()
            probe.standardOutput = outPipe
            probe.standardError = FileHandle.nullDevice
            probe.standardInput = FileHandle.nullDevice
            do {
                try probe.run()
                let data = outPipe.fileHandleForReading.readDataToEndOfFile()
                probe.waitUntilExit()
                if probe.terminationStatus == 0 {
                    let found = (String(data: data, encoding: .utf8) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    if !found.isEmpty && !found.contains("/Application Support/Claude/") && fm.isExecutableFile(atPath: found) {
                        resolved = found
                    }
                }
            } catch {}
        }

        lock.lock()
        claudeBinaryCache[cacheKey] = resolved ?? ""
        lock.unlock()
        return resolved
    }

    // MARK: - Antigravity CLI (agy) Discovery

    private var agyBinaryCache: [String: String] = [:]

    func resolveAntigravityBinary(customPath: String?) -> String? {
        let fm = FileManager.default
        let trimmedCustom = (customPath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let cacheKey = trimmedCustom.isEmpty ? "__auto__" : trimmedCustom
        lock.lock()
        if let cached = agyBinaryCache[cacheKey] {
            lock.unlock()
            return cached.isEmpty ? nil : cached
        }
        lock.unlock()

        var resolved: String? = nil
        if !trimmedCustom.isEmpty {
            let expanded = (trimmedCustom as NSString).expandingTildeInPath
            if fm.isExecutableFile(atPath: expanded) {
                resolved = expanded
            }
        }

        if resolved == nil {
            let home = fm.homeDirectoryForCurrentUser.path
            let candidates = [
                "\(home)/.local/bin/agy",
                "\(home)/.antigravity/antigravity/bin/agy",
                "/opt/homebrew/bin/agy",
                "/usr/local/bin/agy",
                "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
                "/Applications/Google Antigravity.app/Contents/Resources/app/bin/agy"
            ]
            for c in candidates {
                if fm.isExecutableFile(atPath: c) {
                    resolved = c
                    break
                }
            }
        }

        if resolved == nil {
            let probe = Process()
            probe.executableURL = URL(fileURLWithPath: "/bin/zsh")
            probe.arguments = ["-lc", "command -v agy"]
            let outPipe = Pipe()
            probe.standardOutput = outPipe
            probe.standardError = FileHandle.nullDevice
            probe.standardInput = FileHandle.nullDevice
            do {
                try probe.run()
                let data = outPipe.fileHandleForReading.readDataToEndOfFile()
                probe.waitUntilExit()
                if probe.terminationStatus == 0 {
                    let found = (String(data: data, encoding: .utf8) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    if !found.isEmpty && fm.isExecutableFile(atPath: found) {
                        resolved = found
                    }
                }
            } catch {}
        }

        lock.lock()
        agyBinaryCache[cacheKey] = resolved ?? ""
        lock.unlock()
        return resolved
    }

    private static func runProcessSafely(_ proc: Process, outPipe: Pipe, errPipe: Pipe, timeoutSeconds: TimeInterval) throws -> (outData: Data, errData: Data, timedOut: Bool) {
        let bufLock = NSLock()
        var outData = Data()
        var errData = Data()
        let outHandle = outPipe.fileHandleForReading
        let errHandle = errPipe.fileHandleForReading
        let exitSem = DispatchSemaphore(value: 0)

        outHandle.readabilityHandler = { handle in
            let chunk = handle.availableData
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            bufLock.lock()
            outData.append(chunk)
            bufLock.unlock()
        }
        errHandle.readabilityHandler = { handle in
            let chunk = handle.availableData
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            bufLock.lock()
            errData.append(chunk)
            bufLock.unlock()
        }
        proc.terminationHandler = { _ in
            exitSem.signal()
        }

        try proc.run()
        let waitResult = exitSem.wait(timeout: .now() + timeoutSeconds)
        let timedOut = (waitResult == .timedOut)
        if timedOut {
            if proc.isRunning { proc.terminate() }
            _ = exitSem.wait(timeout: .now() + 2.0)
        }
        outHandle.readabilityHandler = nil
        errHandle.readabilityHandler = nil
        if !timedOut {
            let tailOut = outHandle.readDataToEndOfFile()
            let tailErr = errHandle.readDataToEndOfFile()
            bufLock.lock()
            if !tailOut.isEmpty { outData.append(tailOut) }
            if !tailErr.isEmpty { errData.append(tailErr) }
            bufLock.unlock()
        }
        bufLock.lock()
        let finalOut = outData
        let finalErr = errData
        bufLock.unlock()
        return (finalOut, finalErr, timedOut)
    }

    // MARK: - Config & Key Management Payload

    func getConfigPayload() -> [String: Any] {
        lock.lock()
        let snap = config
        lock.unlock()

        let detectedAgy = resolveAntigravityBinary(customPath: snap.antigravityPath) ?? ""
        let detectedClaude = resolveClaudeCodeBinary(customPath: snap.claudeCodePath) ?? ""

        let providerPayloads: [[String: Any]] = Self.providers.map { p in
            let hasKey = KeychainManager.shared.loadKey(for: p.id) != nil
            let masked = KeychainManager.shared.maskedPreview(for: p.id)
            let model = snap.selectedModels[p.id] ?? p.defaultModel
            // Local CLI providers use the same per-provider fields as the Windows app.
            let cliCommand: String? = p.id == "antigravity" ? "agy" : (p.id == "claude_code" ? "claude" : nil)
            let cliDetected = p.id == "antigravity" ? detectedAgy : (p.id == "claude_code" ? detectedClaude : "")
            let cliCustom = p.id == "antigravity" ? (snap.antigravityPath ?? "") : (p.id == "claude_code" ? (snap.claudeCodePath ?? "") : "")
            var entry: [String: Any] = [
                "id": p.id,
                "name": p.name,
                "requiresKey": p.requiresKey,
                "hasKey": hasKey,
                "maskedKey": masked,
                "selectedModel": model,
                "presetModels": p.presetModels,
                "defaultBaseURL": p.defaultBaseURL,
                "supportsVision": p.supportsVision
            ]
            if let cmd = cliCommand {
                entry["isLocalCli"] = true
                entry["cliCommand"] = cmd
                entry["cliAvailable"] = !cliDetected.isEmpty
                entry["cliDetectedPath"] = cliDetected
                entry["cliCustomPath"] = cliCustom
                entry["cliBridgeConnected"] = true // built in on the Mac: no separate bridge
            }
            return entry
        }

        return [
            "activeProvider": snap.activeProvider,
            "customBaseURL": snap.customBaseURL,
            "antigravityPath": snap.antigravityPath ?? "",
            "antigravityDetectedPath": detectedAgy,
            "claudeCodePath": snap.claudeCodePath ?? "",
            "claudeCodeDetectedPath": detectedClaude,
            "providers": providerPayloads
        ]
    }

    func updatePreferences(activeProvider: String?, providerModel: (String, String)?, customBaseURL: String?, antigravityPath: String? = nil, claudeCodePath: String? = nil) {
        lock.lock()
        if let ap = activeProvider, Self.providers.contains(where: { $0.id == ap }) {
            config.activeProvider = ap
        }
        if let (pid, model) = providerModel, !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            config.selectedModels[pid] = model.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let customURL = customBaseURL, !customURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            config.customBaseURL = customURL.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let agyPath = antigravityPath {
            let trimmed = agyPath.trimmingCharacters(in: .whitespacesAndNewlines)
            config.antigravityPath = trimmed.isEmpty ? nil : trimmed
        }
        if let ccPath = claudeCodePath {
            let trimmed = ccPath.trimmingCharacters(in: .whitespacesAndNewlines)
            config.claudeCodePath = trimmed.isEmpty ? nil : trimmed
        }
        saveConfigLocked()
        lock.unlock()
    }

    private func saveConfigLocked() {
        if let data = try? JSONEncoder().encode(config) {
            try? data.write(to: configURL, options: .atomic)
        }
    }

    private func readConfigSnapshot() -> SavedAIConfig {
        lock.lock()
        defer { lock.unlock() }
        return config
    }

    // MARK: - Live Model List Discovery

    func fetchRemoteModels(providerId: String?) async throws -> [String] {
        let snap = readConfigSnapshot()
        let pid = (providerId?.isEmpty == false) ? providerId! : snap.activeProvider
        let customBase = snap.customBaseURL

        guard let desc = Self.providers.first(where: { $0.id == pid }) else {
            return []
        }
        if pid == "antigravity" {
            guard let agyBin = resolveAntigravityBinary(customPath: snap.antigravityPath) else {
                throw AIError.invalidEndpoint("Antigravity CLI (agy) not found. Install Antigravity CLI and sign in once via Terminal (`agy`), or specify its path in Settings.")
            }
            let liveModels = try await fetchAntigravityCLIModels(binaryPath: agyBin)
            return liveModels.isEmpty ? desc.presetModels : liveModels
        }
        if pid == "claude_code" {
            // The claude CLI has no command that lists models; it takes aliases and full model IDs.
            guard resolveClaudeCodeBinary(customPath: snap.claudeCodePath) != nil else {
                throw AIError.invalidEndpoint(Self.claudeCodeNotFoundMessage)
            }
            return desc.presetModels
        }

        let apiKey = KeychainManager.shared.loadKey(for: pid) ?? ""
        if desc.requiresKey && apiKey.isEmpty {
            throw AIError.missingAPIKey(desc.name)
        }

        if pid == "gemini" {
            var comps = URLComponents(string: "\(desc.defaultBaseURL)/models")
            comps?.queryItems = [
                URLQueryItem(name: "pageSize", value: "100")
            ]
            guard let url = comps?.url else { throw AIError.invalidEndpoint(desc.defaultBaseURL) }
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.setValue(apiKey, forHTTPHeaderField: "x-goog-api-key")
            let (data, resp) = try await session.data(for: req)
            try Self.checkHTTP(resp, data: data)
            guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let models = json["models"] as? [[String: Any]] else { return desc.presetModels }
            let names = models.compactMap { m -> String? in
                guard let name = m["name"] as? String else { return nil }
                let methods = (m["supportedGenerationMethods"] as? [String]) ?? []
                guard methods.isEmpty || methods.contains("generateContent") else { return nil }
                let shortName = name.replacingOccurrences(of: "models/", with: "")
                if shortName.contains("embedding") || shortName.hasPrefix("aqa") { return nil }
                return shortName
            }.reversed()
            let ordered = Array(names)
            return ordered.isEmpty ? desc.presetModels : ordered
        } else if pid == "anthropic" {
            guard let url = URL(string: "\(desc.defaultBaseURL)/models") else {
                throw AIError.invalidEndpoint(desc.defaultBaseURL)
            }
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.setValue(apiKey, forHTTPHeaderField: "x-api-key")
            req.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
            let (data, resp) = try await session.data(for: req)
            try Self.checkHTTP(resp, data: data)
            guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let arr = json["data"] as? [[String: Any]] else { return desc.presetModels }
            let ids = arr.compactMap { $0["id"] as? String }
            return ids.isEmpty ? desc.presetModels : ids
        } else {
            let rawBase = (pid == "custom" ? customBase : desc.defaultBaseURL).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            guard let url = URL(string: "\(rawBase)/models") else {
                throw AIError.invalidEndpoint(rawBase)
            }
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            if !apiKey.isEmpty {
                req.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
            }
            let (data, resp) = try await session.data(for: req)
            try Self.checkHTTP(resp, data: data)
            guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let arr = json["data"] as? [[String: Any]] else { return desc.presetModels }
            let ids = arr.compactMap { $0["id"] as? String }.sorted()
            return ids.isEmpty ? desc.presetModels : ids
        }
    }

    // MARK: - Unified Chat & Multimodal Completion

    func sendChat(
        providerId: String?,
        modelOverride: String?,
        systemPrompt: String,
        messages: [ChatMessage],
        temperature: Double = 0.2
    ) async throws -> (reply: String, providerName: String, modelUsed: String, truncated: Bool, finishReason: String) {
        let snap = readConfigSnapshot()
        let pid = (providerId?.isEmpty == false) ? providerId! : snap.activeProvider
        let customBase = snap.customBaseURL
        let savedModel = snap.selectedModels[pid]

        let desc = Self.providers.first(where: { $0.id == pid }) ?? Self.providers[0]
        let model = (modelOverride?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
            ? modelOverride!.trimmingCharacters(in: .whitespacesAndNewlines)
            : (savedModel ?? desc.defaultModel)

        let apiKey = KeychainManager.shared.loadKey(for: desc.id) ?? ""
        if desc.requiresKey && apiKey.isEmpty {
            throw AIError.missingAPIKey(desc.name)
        }

        let res: (reply: String, truncated: Bool, finishReason: String)
        switch desc.id {
        case "antigravity":
            guard let agyBin = resolveAntigravityBinary(customPath: snap.antigravityPath) else {
                throw AIError.invalidEndpoint("Antigravity CLI (agy) was not found. Install Antigravity CLI and run `agy` once in Terminal to sign in, or set the binary path in Settings (⌘,).")
            }
            res = try await callAntigravityCLI(binaryPath: agyBin, model: model, systemPrompt: systemPrompt, messages: messages)
        case "claude_code":
            guard let claudeBin = resolveClaudeCodeBinary(customPath: snap.claudeCodePath) else {
                throw AIError.invalidEndpoint(Self.claudeCodeNotFoundMessage)
            }
            res = try await callClaudeCodeCLI(binaryPath: claudeBin, model: model, systemPrompt: systemPrompt, messages: messages)
        case "gemini":
            res = try await callGemini(apiKey: apiKey, baseURL: desc.defaultBaseURL, model: model, systemPrompt: systemPrompt, messages: messages, temperature: temperature)
        case "anthropic":
            res = try await callAnthropic(apiKey: apiKey, baseURL: desc.defaultBaseURL, model: model, systemPrompt: systemPrompt, messages: messages, temperature: temperature)
        default:
            let base = (desc.id == "custom" ? customBase : desc.defaultBaseURL).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            res = try await callOpenAICompatible(providerId: desc.id, apiKey: apiKey, baseURL: base, model: model, systemPrompt: systemPrompt, messages: messages, temperature: temperature)
        }

        return (res.reply, desc.name, model, res.truncated, res.finishReason)
    }

    // MARK: - Provider Implementations

    private func fetchAntigravityCLIModels(binaryPath: String) async throws -> [String] {
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: binaryPath)
                proc.arguments = ["models"]

                var env = ProcessInfo.processInfo.environment
                let home = FileManager.default.homeDirectoryForCurrentUser.path
                let extraPaths = [
                    "\(home)/.local/bin",
                    "\(home)/.antigravity/antigravity/bin",
                    "/opt/homebrew/bin",
                    "/usr/local/bin",
                    "/usr/bin",
                    "/bin"
                ].joined(separator: ":")
                env["PATH"] = extraPaths + (env["PATH"].map { ":\($0)" } ?? "")
                env["NO_COLOR"] = "1"
                proc.environment = env

                let outPipe = Pipe()
                let errPipe = Pipe()
                proc.standardOutput = outPipe
                proc.standardError = errPipe
                proc.standardInput = FileHandle.nullDevice

                let outData: Data
                let errData: Data
                do {
                    let ran = try Self.runProcessSafely(proc, outPipe: outPipe, errPipe: errPipe, timeoutSeconds: 25)
                    if ran.timedOut {
                        continuation.resume(throwing: AIError.invalidEndpoint("`agy models` timed out after 25 seconds."))
                        return
                    }
                    outData = ran.outData
                    errData = ran.errData
                } catch {
                    continuation.resume(throwing: AIError.invalidEndpoint("Could not run `agy models`: \(error.localizedDescription)"))
                    return
                }

                let rawOut = String(data: outData, encoding: .utf8) ?? ""
                let rawErr = String(data: errData, encoding: .utf8) ?? ""
                if proc.terminationStatus != 0 && rawOut.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    let msg = rawErr.trimmingCharacters(in: .whitespacesAndNewlines)
                    continuation.resume(throwing: AIError.httpError(Int(proc.terminationStatus), "`agy models` failed: \(msg.isEmpty ? "Exit \(proc.terminationStatus)" : msg)"))
                    return
                }

                let ansiRegex = try? NSRegularExpression(pattern: "\\x1B\\[[0-9;]*[A-Za-z]")
                let cleanOut = ansiRegex?.stringByReplacingMatches(in: rawOut, range: NSRange(rawOut.startIndex..., in: rawOut), withTemplate: "") ?? rawOut

                let idRegex = try? NSRegularExpression(pattern: "^[a-z0-9][a-z0-9._-]{2,}$")
                var seen = Set<String>()
                var parsed: [String] = []
                let skipWords: Set<String> = ["model", "models", "available", "id", "name", "tier", "default", "description", "identifier", "alias", "plan"]

                for rawLine in cleanOut.components(separatedBy: .newlines) {
                    var line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
                    if line.isEmpty { continue }
                    while let first = line.first, ["*", "•", "✓", "✔", "→", "▸", "-", "│", "|"].contains(String(first)) {
                        line = String(line.dropFirst()).trimmingCharacters(in: .whitespaces)
                    }
                    guard let token = line.split(whereSeparator: { $0.isWhitespace || $0 == "|" || $0 == "│" }).first else { continue }
                    let candidate = String(token).lowercased()
                    guard candidate.contains("-") || candidate == "auto", !skipWords.contains(candidate) else { continue }
                    if let regex = idRegex {
                        let range = NSRange(candidate.startIndex..., in: candidate)
                        guard regex.firstMatch(in: candidate, range: range) != nil else { continue }
                    }
                    if !seen.contains(candidate) {
                        seen.insert(candidate)
                        parsed.append(candidate)
                    }
                }
                continuation.resume(returning: parsed)
            }
        }
    }

    private func callAntigravityCLI(
        binaryPath: String,
        model: String,
        systemPrompt: String,
        messages: [ChatMessage]
    ) async throws -> (reply: String, truncated: Bool, finishReason: String) {
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let fm = FileManager.default
                let workDir = fm.temporaryDirectory.appendingPathComponent("cjw_agy_\(UUID().uuidString)", isDirectory: true)
                try? fm.createDirectory(at: workDir, withIntermediateDirectories: true)
                defer { try? fm.removeItem(at: workDir) }

                var imageRefs: [String] = []
                var imgCounter = 0
                var expectedImages = 0
                for msg in messages {
                    for img in msg.images {
                        expectedImages += 1
                        if let rawData = Data(base64Encoded: img.base64Data), !rawData.isEmpty {
                            imgCounter += 1
                            let ext = img.mimeType.contains("jpeg") ? "jpg" : "png"
                            let filename = "page_\(imgCounter).\(ext)"
                            let fileURL = workDir.appendingPathComponent(filename)
                            if (try? rawData.write(to: fileURL, options: .atomic)) != nil,
                               fm.fileExists(atPath: fileURL.path) {
                                imageRefs.append("@\(filename)")
                            }
                        }
                    }
                }
                if expectedImages > 0 && imageRefs.isEmpty {
                    continuation.resume(throwing: AIError.invalidEndpoint("Could not stage PDF page image(s) for Antigravity CLI."))
                    return
                }

                var sections: [String] = []
                sections.append("[Headless Execution Rules]\nDo NOT run shell commands, do NOT search the filesystem, do NOT write or edit files, and do NOT spawn subagents. Only inspect the attached file(s) in the current directory (if any) and output your final answer directly.")
                if !systemPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    sections.append("[System Instructions]\n\(systemPrompt)")
                }
                if !imageRefs.isEmpty {
                    sections.append("[Attached Page Images — inspect all of these files in the current directory]\n\(imageRefs.joined(separator: " "))")
                }
                if messages.count == 1, let only = messages.first {
                    sections.append(only.text)
                } else {
                    let transcript = messages.map { m in
                        let speaker = m.role == "assistant" ? "Assistant" : "User"
                        return "\(speaker):\n\(m.text)"
                    }.joined(separator: "\n\n---\n\n")
                    sections.append("[Conversation]\n\(transcript)")
                }
                let fullPrompt = sections.joined(separator: "\n\n")

                let promptArg: String
                if fullPrompt.utf8.count > 32768 {
                    let promptFile = workDir.appendingPathComponent("prompt_input.txt")
                    if (try? fullPrompt.write(to: promptFile, atomically: true, encoding: .utf8)) != nil {
                        promptArg = "Read and follow all instructions in @prompt_input.txt verbatim."
                    } else {
                        promptArg = fullPrompt
                    }
                } else {
                    promptArg = fullPrompt
                }

                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: binaryPath)
                proc.currentDirectoryURL = workDir

                var args = ["-p", promptArg, "--output-format", "stream-json", "--print-timeout", "600s"]
                let cleanModel = model.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleanModel.isEmpty && cleanModel.lowercased() != "auto" {
                    args.append(contentsOf: ["--model", cleanModel])
                }
                proc.arguments = args

                var env = ProcessInfo.processInfo.environment
                let home = fm.homeDirectoryForCurrentUser.path
                let extraPaths = [
                    "\(home)/.local/bin",
                    "\(home)/.antigravity/antigravity/bin",
                    "/opt/homebrew/bin",
                    "/usr/local/bin",
                    "/usr/bin",
                    "/bin"
                ].joined(separator: ":")
                env["PATH"] = extraPaths + (env["PATH"].map { ":\($0)" } ?? "")
                proc.environment = env

                let outPipe = Pipe()
                let errPipe = Pipe()
                proc.standardOutput = outPipe
                proc.standardError = errPipe
                proc.standardInput = FileHandle.nullDevice

                let cancelId = UUID().uuidString
                let cancelLock = NSLock()
                var userCancelled = false
                self.registerCancelHandler(cancelId) {
                    cancelLock.lock()
                    userCancelled = true
                    cancelLock.unlock()
                    if proc.isRunning { proc.terminate() }
                }
                defer { self.unregisterCancelHandler(cancelId) }

                let outData: Data
                let errData: Data
                let timedOut: Bool
                do {
                    let ran = try Self.runProcessSafely(proc, outPipe: outPipe, errPipe: errPipe, timeoutSeconds: 615)
                    outData = ran.outData
                    errData = ran.errData
                    timedOut = ran.timedOut
                } catch {
                    continuation.resume(throwing: AIError.invalidEndpoint("Could not launch Antigravity CLI at \(binaryPath): \(error.localizedDescription)"))
                    return
                }

                cancelLock.lock()
                let wasCancelled = userCancelled
                cancelLock.unlock()
                if wasCancelled {
                    continuation.resume(throwing: AIError.cancelled)
                    return
                }

                let outStr = (String(data: outData, encoding: .utf8) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let errStr = (String(data: errData, encoding: .utf8) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

                // Parse stream-json NDJSON events (also compatible with single-object JSON fallback).
                var resultResponse = ""
                var resultError = ""
                var streamedDeltas = ""
                var lastStepNote = ""
                if !outStr.isEmpty {
                    for rawLine in outStr.components(separatedBy: .newlines) {
                        let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard line.hasPrefix("{"),
                              let lineData = line.data(using: .utf8),
                              let obj = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any] else { continue }
                        if let ev = obj["event"] as? String {
                            if ev == "result", let resObj = obj["result"] as? [String: Any] {
                                if let e = resObj["error"] as? String, !e.isEmpty { resultError = e }
                                if let r = resObj["response"] as? String, !r.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                    resultResponse = r.trimmingCharacters(in: .whitespacesAndNewlines)
                                }
                            } else if ev == "step_update", let su = obj["step_update"] as? [String: Any] {
                                let sType = (su["step_type"] as? String) ?? ""
                                let tName = (su["tool_name"] as? String) ?? ""
                                let stateStr = (su["state"] as? String) ?? ""
                                if !tName.isEmpty {
                                    lastStepNote = "tool \(tName) (\(stateStr))"
                                } else if !sType.isEmpty {
                                    lastStepNote = "\(sType) (\(stateStr))"
                                }
                                if let delta = su["text_delta"] as? String, !delta.isEmpty {
                                    streamedDeltas += delta
                                }
                            }
                        } else {
                            if let e = obj["error"] as? String, !e.isEmpty { resultError = e }
                            if let r = obj["response"] as? String, !r.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                resultResponse = r.trimmingCharacters(in: .whitespacesAndNewlines)
                            } else if let t = obj["text"] as? String, !t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                resultResponse = t.trimmingCharacters(in: .whitespacesAndNewlines)
                            }
                        }
                    }
                }

                if timedOut {
                    let modelTag = cleanModel.isEmpty ? "default" : cleanModel
                    let stepInfo = lastStepNote.isEmpty ? "" : " during \(lastStepNote)"
                    let errHint = errStr.isEmpty ? "" : " — \(String(errStr.prefix(160)))"
                    continuation.resume(throwing: AIError.httpError(408, "Antigravity CLI timed out after 10 minutes (model: \(modelTag)\(stepInfo))\(errHint). Try switching to a faster model such as gemini-4-hydrogen-medium or gemini-4-neon-medium."))
                    return
                }

                if !resultError.isEmpty {
                    continuation.resume(throwing: AIError.httpError(Int(proc.terminationStatus), "Antigravity CLI error: \(resultError)"))
                    return
                }

                if !resultResponse.isEmpty {
                    continuation.resume(returning: (resultResponse, false, "stop"))
                    return
                }

                let cleanDelta = streamedDeltas.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleanDelta.isEmpty {
                    continuation.resume(returning: (cleanDelta, false, "stop"))
                    return
                }

                if proc.terminationStatus != 0 {
                    let detail = !errStr.isEmpty ? errStr : (!outStr.isEmpty ? outStr : "Exit status \(proc.terminationStatus). Make sure you ran `agy` once in Terminal to sign in.")
                    continuation.resume(throwing: AIError.httpError(Int(proc.terminationStatus), "Antigravity CLI failed: \(String(detail.prefix(380)))"))
                    return
                }

                if !outStr.isEmpty {
                    continuation.resume(returning: (outStr, false, "stop"))
                } else {
                    continuation.resume(throwing: AIError.emptyResponse("Antigravity CLI returned empty output. Try running `agy -p \"hello\"` in Terminal to verify your sign-in session."))
                }
            }
        }
    }

    static let claudeCodeNotFoundMessage = "Claude Code CLI (claude) was not found. Install it in Terminal with `curl -fsSL https://claude.ai/install.sh | bash`, run `claude` once to sign in, or set the binary path in Settings (⌘,). (The copy inside the Claude desktop app can't be used on its own.)"

    private func callClaudeCodeCLI(
        binaryPath: String,
        model: String,
        systemPrompt: String,
        messages: [ChatMessage]
    ) async throws -> (reply: String, truncated: Bool, finishReason: String) {
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let fm = FileManager.default
                let workDir = fm.temporaryDirectory.appendingPathComponent("cjw_claude_\(UUID().uuidString)", isDirectory: true)
                try? fm.createDirectory(at: workDir, withIntermediateDirectories: true)
                defer { try? fm.removeItem(at: workDir) }

                // Page images are staged as files; Claude Code looks at them with its Read tool.
                var imageFiles: [String] = []
                var expectedImages = 0
                for msg in messages {
                    for img in msg.images {
                        expectedImages += 1
                        if let rawData = Data(base64Encoded: img.base64Data), !rawData.isEmpty {
                            let ext = img.mimeType.contains("jpeg") ? "jpg" : "png"
                            let filename = "page_\(imageFiles.count + 1).\(ext)"
                            let fileURL = workDir.appendingPathComponent(filename)
                            if (try? rawData.write(to: fileURL, options: .atomic)) != nil {
                                imageFiles.append(fileURL.path)
                            }
                        }
                    }
                }
                if expectedImages > 0 && imageFiles.isEmpty {
                    continuation.resume(throwing: AIError.invalidEndpoint("Could not stage PDF page image(s) for Claude Code CLI."))
                    return
                }

                var sysSections: [String] = []
                sysSections.append("You are the AI assistant inside Classical Japanese Workbench, running headless. Do not write or edit files and do not run commands. \(imageFiles.isEmpty ? "Answer" : "Use the Read tool only to look at the attached page image files, then answer") directly with your final reply text, following the instructions below exactly.")
                if !systemPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    sysSections.append(systemPrompt)
                }
                let sysFile = workDir.appendingPathComponent("system_prompt.txt")
                let promptFile = workDir.appendingPathComponent("prompt_input.txt")

                var sections: [String] = []
                if !imageFiles.isEmpty {
                    sections.append("[Attached page images — read every one of these files before answering]\n" + imageFiles.joined(separator: "\n"))
                }
                if messages.count == 1, let only = messages.first {
                    sections.append(only.text)
                } else {
                    let transcript = messages.map { m in
                        let speaker = m.role == "assistant" ? "Assistant" : "User"
                        return "\(speaker):\n\(m.text)"
                    }.joined(separator: "\n\n---\n\n")
                    sections.append("[Conversation so far — write the next Assistant reply]\n\(transcript)")
                }
                do {
                    try sysSections.joined(separator: "\n\n").write(to: sysFile, atomically: true, encoding: .utf8)
                    try sections.joined(separator: "\n\n").write(to: promptFile, atomically: true, encoding: .utf8)
                } catch {
                    continuation.resume(throwing: AIError.invalidEndpoint("Could not write the prompt for Claude Code CLI: \(error.localizedDescription)"))
                    return
                }

                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: binaryPath)
                proc.currentDirectoryURL = workDir

                var args = [
                    "-p",
                    "--output-format", "json",
                    "--system-prompt-file", sysFile.path,
                    "--tools", imageFiles.isEmpty ? "" : "Read",
                    "--strict-mcp-config",
                    "--disable-slash-commands",
                    "--no-session-persistence"
                ]
                if !imageFiles.isEmpty {
                    args.append(contentsOf: ["--allowedTools", "Read"])
                }
                let cleanModel = model.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleanModel.isEmpty && !["auto", "default"].contains(cleanModel.lowercased()) {
                    args.append(contentsOf: ["--model", cleanModel])
                }
                proc.arguments = args

                var env = ProcessInfo.processInfo.environment
                let home = fm.homeDirectoryForCurrentUser.path
                let extraPaths = [
                    "\(home)/.local/bin",
                    "/opt/homebrew/bin",
                    "/usr/local/bin",
                    "/usr/bin",
                    "/bin"
                ].joined(separator: ":")
                env["PATH"] = extraPaths + (env["PATH"].map { ":\($0)" } ?? "")
                env["NO_COLOR"] = "1"
                // If the app was itself started from a Claude Code session, don't let the child think it is nested.
                env.removeValue(forKey: "CLAUDECODE")
                env.removeValue(forKey: "CLAUDE_CODE_ENTRYPOINT")
                proc.environment = env

                guard let stdinHandle = FileHandle(forReadingAtPath: promptFile.path) else {
                    continuation.resume(throwing: AIError.invalidEndpoint("Could not open the prompt for Claude Code CLI."))
                    return
                }
                defer { try? stdinHandle.close() }
                let outPipe = Pipe()
                let errPipe = Pipe()
                proc.standardOutput = outPipe
                proc.standardError = errPipe
                proc.standardInput = stdinHandle

                let cancelId = UUID().uuidString
                let cancelLock = NSLock()
                var userCancelled = false
                self.registerCancelHandler(cancelId) {
                    cancelLock.lock()
                    userCancelled = true
                    cancelLock.unlock()
                    if proc.isRunning { proc.terminate() }
                }
                defer { self.unregisterCancelHandler(cancelId) }

                let outData: Data
                let errData: Data
                let timedOut: Bool
                do {
                    let ran = try Self.runProcessSafely(proc, outPipe: outPipe, errPipe: errPipe, timeoutSeconds: 600)
                    outData = ran.outData
                    errData = ran.errData
                    timedOut = ran.timedOut
                } catch {
                    continuation.resume(throwing: AIError.invalidEndpoint("Could not launch Claude Code CLI at \(binaryPath): \(error.localizedDescription)"))
                    return
                }

                cancelLock.lock()
                let wasCancelled = userCancelled
                cancelLock.unlock()
                if wasCancelled {
                    continuation.resume(throwing: AIError.cancelled)
                    return
                }

                let outStr = (String(data: outData, encoding: .utf8) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let errStr = (String(data: errData, encoding: .utf8) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

                if timedOut {
                    let modelTag = cleanModel.isEmpty ? "default" : cleanModel
                    continuation.resume(throwing: AIError.httpError(408, "Claude Code CLI timed out after 10 minutes (model: \(modelTag)). Try a faster model such as sonnet or haiku."))
                    return
                }

                // --output-format json prints one result object (the last JSON line, if anything else came first).
                var resultObj: [String: Any]? = nil
                for rawLine in outStr.components(separatedBy: .newlines).reversed() {
                    let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard line.hasPrefix("{"), let d = line.data(using: .utf8),
                          let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { continue }
                    resultObj = obj
                    break
                }
                if resultObj == nil, let d = outStr.data(using: .utf8) {
                    resultObj = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
                }

                if let obj = resultObj {
                    let text = ((obj["result"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let isError = (obj["is_error"] as? Bool) ?? false
                    if isError {
                        let apiErr = (obj["api_error"] as? String) ?? ""
                        var detail = text.isEmpty ? ((obj["subtype"] as? String) ?? "unknown error") : text
                        if apiErr == "no_credential" || detail.lowercased().contains("not logged in") {
                            detail += " — run `claude` once in Terminal and sign in."
                        }
                        continuation.resume(throwing: AIError.httpError(Int(proc.terminationStatus), "Claude Code CLI error: \(String(detail.prefix(380)))"))
                        return
                    }
                    if !text.isEmpty {
                        let subtype = (obj["subtype"] as? String) ?? ""
                        let stop = (obj["stop_reason"] as? String) ?? ""
                        let truncated = stop == "max_tokens" || subtype == "error_max_turns"
                        continuation.resume(returning: (text, truncated, truncated ? "length" : "stop"))
                        return
                    }
                }

                if proc.terminationStatus != 0 {
                    let detail = !errStr.isEmpty ? errStr : (!outStr.isEmpty ? outStr : "Exit status \(proc.terminationStatus). Make sure you ran `claude` once in Terminal to sign in.")
                    continuation.resume(throwing: AIError.httpError(Int(proc.terminationStatus), "Claude Code CLI failed: \(String(detail.prefix(380)))"))
                    return
                }
                continuation.resume(throwing: AIError.emptyResponse("Claude Code CLI returned no reply. Try running `claude -p \"hello\"` in Terminal to check your sign-in."))
            }
        }
    }

    private func callGemini(
        apiKey: String,
        baseURL: String,
        model: String,
        systemPrompt: String,
        messages: [ChatMessage],
        temperature: Double
    ) async throws -> (reply: String, truncated: Bool, finishReason: String) {
        let cleanModel = model.replacingOccurrences(of: "models/", with: "")
        let encodedModel = cleanModel.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? cleanModel
        guard let url = URL(string: "\(baseURL)/models/\(encodedModel):generateContent") else {
            throw AIError.invalidEndpoint("\(baseURL)/models/\(cleanModel):generateContent")
        }

        var contents: [[String: Any]] = []
        for msg in messages {
            var parts: [[String: Any]] = []
            for img in msg.images {
                parts.append([
                    "inline_data": [
                        "mime_type": img.mimeType,
                        "data": img.base64Data
                    ]
                ])
            }
            if !msg.text.isEmpty {
                parts.append(["text": msg.text])
            }
            if !parts.isEmpty {
                contents.append([
                    "role": msg.role == "assistant" ? "model" : "user",
                    "parts": parts
                ])
            }
        }

        var body: [String: Any] = [
            "contents": contents
        ]
        if !systemPrompt.isEmpty {
            body["systemInstruction"] = [
                "parts": [["text": systemPrompt]]
            ]
        }
        // Note: newer Gemini 3.5/3.6/3.8 thinking models reject legacy sampling parameters on some tiers,
        // so only set maxOutputTokens safely.
        body["generationConfig"] = [
            "maxOutputTokens": 16384
        ]

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(apiKey, forHTTPHeaderField: "x-goog-api-key")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)

        let (data, resp) = try await session.data(for: req)
        try Self.checkHTTP(resp, data: data)

        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let candidates = json["candidates"] as? [[String: Any]],
              let first = candidates.first,
              let content = first["content"] as? [String: Any],
              let parts = content["parts"] as? [[String: Any]] else {
            throw AIError.emptyResponse("Unexpected Gemini payload format")
        }

        let finishReason = (first["finishReason"] as? String) ?? ""
        let truncated = finishReason == "MAX_TOKENS"

        var textPieces: [String] = []
        for part in parts {
            if let isThought = part["thought"] as? Bool, isThought {
                continue
            }
            if let t = part["text"] as? String {
                textPieces.append(t)
            }
        }
        let joined = textPieces.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !joined.isEmpty else {
            throw AIError.emptyResponse("Gemini returned no text output")
        }
        return (joined, truncated, finishReason)
    }

    private func callAnthropic(
        apiKey: String,
        baseURL: String,
        model: String,
        systemPrompt: String,
        messages: [ChatMessage],
        temperature: Double
    ) async throws -> (reply: String, truncated: Bool, finishReason: String) {
        guard let url = URL(string: "\(baseURL)/messages") else {
            throw AIError.invalidEndpoint("\(baseURL)/messages")
        }

        var apiMessages: [[String: Any]] = []
        for msg in messages {
            var contentBlocks: [[String: Any]] = []
            for img in msg.images {
                contentBlocks.append([
                    "type": "image",
                    "source": [
                        "type": "base64",
                        "media_type": img.mimeType,
                        "data": img.base64Data
                    ]
                ])
            }
            if !msg.text.isEmpty {
                contentBlocks.append([
                    "type": "text",
                    "text": msg.text
                ])
            }
            if !contentBlocks.isEmpty {
                apiMessages.append([
                    "role": msg.role == "assistant" ? "assistant" : "user",
                    "content": contentBlocks
                ])
            }
        }

        var body: [String: Any] = [
            "model": model,
            "max_tokens": 8192,
            "messages": apiMessages
        ]
        if !systemPrompt.isEmpty {
            body["system"] = systemPrompt
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(apiKey, forHTTPHeaderField: "x-api-key")
        req.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)

        let (data, resp) = try await session.data(for: req)
        try Self.checkHTTP(resp, data: data)

        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let content = json["content"] as? [[String: Any]] else {
            throw AIError.emptyResponse("Unexpected Anthropic payload format")
        }

        let stopReason = (json["stop_reason"] as? String) ?? ""
        let truncated = stopReason == "max_tokens"

        let text = content.compactMap { block -> String? in
            guard (block["type"] as? String) == "text" else { return nil }
            return block["text"] as? String
        }.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)

        guard !text.isEmpty else {
            throw AIError.emptyResponse("Anthropic returned no text content")
        }
        return (text, truncated, stopReason)
    }

    private func callOpenAICompatible(
        providerId: String,
        apiKey: String,
        baseURL: String,
        model: String,
        systemPrompt: String,
        messages: [ChatMessage],
        temperature: Double
    ) async throws -> (reply: String, truncated: Bool, finishReason: String) {
        let endpoint = baseURL.hasSuffix("/chat/completions") ? baseURL : "\(baseURL)/chat/completions"
        guard let url = URL(string: endpoint) else {
            throw AIError.invalidEndpoint(endpoint)
        }

        var apiMessages: [[String: Any]] = []
        if !systemPrompt.isEmpty {
            apiMessages.append([
                "role": "system",
                "content": systemPrompt
            ])
        }

        for msg in messages {
            let role = msg.role == "assistant" ? "assistant" : "user"
            if msg.images.isEmpty {
                apiMessages.append([
                    "role": role,
                    "content": msg.text
                ])
            } else {
                var contentArr: [[String: Any]] = []
                if !msg.text.isEmpty {
                    contentArr.append([
                        "type": "text",
                        "text": msg.text
                    ])
                }
                for img in msg.images {
                    contentArr.append([
                        "type": "image_url",
                        "image_url": [
                            "url": "data:\(img.mimeType);base64,\(img.base64Data)"
                        ]
                    ])
                }
                apiMessages.append([
                    "role": role,
                    "content": contentArr
                ])
            }
        }

        var body: [String: Any] = [
            "model": model,
            "messages": apiMessages
        ]
        if providerId == "openai" {
            body["max_completion_tokens"] = 16384
        } else {
            body["max_tokens"] = 16384
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if !apiKey.isEmpty {
            req.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        }
        if providerId == "openrouter" {
            req.setValue("Classical Japanese Workbench (macOS)", forHTTPHeaderField: "X-Title")
        }
        req.httpBody = try JSONSerialization.data(withJSONObject: body)

        let (data, resp) = try await session.data(for: req)
        try Self.checkHTTP(resp, data: data)

        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let choices = json["choices"] as? [[String: Any]],
              let first = choices.first,
              let message = first["message"] as? [String: Any] else {
            throw AIError.emptyResponse("Unexpected chat completions format")
        }

        let finishReason = (first["finish_reason"] as? String) ?? ""
        let truncated = finishReason == "length"

        if let str = message["content"] as? String, !str.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return (str.trimmingCharacters(in: .whitespacesAndNewlines), truncated, finishReason)
        }
        if let arr = message["content"] as? [[String: Any]] {
            let joined = arr.compactMap { $0["text"] as? String }.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty { return (joined, truncated, finishReason) }
        }
        throw AIError.emptyResponse("Provider returned an empty message")
    }

    private static func checkHTTP(_ response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else { return }
        guard (200...299).contains(http.statusCode) else {
            var errMsg = String(data: data, encoding: .utf8) ?? "Unknown error"
            if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if let errObj = json["error"] as? [String: Any], let msg = errObj["message"] as? String {
                    errMsg = msg
                } else if let errStr = json["error"] as? String {
                    errMsg = errStr
                } else if let msg = json["message"] as? String {
                    errMsg = msg
                }
            }
            if errMsg.count > 360 {
                errMsg = String(errMsg.prefix(360)) + "…"
            }
            throw AIError.httpError(http.statusCode, errMsg)
        }
    }
}
