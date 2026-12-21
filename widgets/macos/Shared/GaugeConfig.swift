import Foundation
import Security

struct GaugeSettings: Codable, Sendable {
    var serverURL: String
    var showSpend: Bool

    static let defaultLocalURL = "http://127.0.0.1:4789"
    static let `default` = GaugeSettings(serverURL: defaultLocalURL, showSpend: true)
}

enum GaugeConfigStore {
    static let suiteName = "group.dev.hamzalabs.agentgauge"
    static let keychainService = "t3code-usage-dashboard-agent"
    private static let settingsKey = "agent_gauge_settings_v1"
    private static let cacheKey = "agent_gauge_last_payload_v1"

    private static var defaults: UserDefaults {
        UserDefaults(suiteName: suiteName) ?? .standard
    }

    private static var cliConfigDir: URL {
        if let xdg = ProcessInfo.processInfo.environment["XDG_CONFIG_HOME"], !xdg.isEmpty {
            return URL(fileURLWithPath: xdg).appendingPathComponent("usage-dashboard", isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".config", isDirectory: true)
            .appendingPathComponent("usage-dashboard", isDirectory: true)
    }

    private static var cliAgentConfigURL: URL {
        cliConfigDir.appendingPathComponent("agent.json")
    }

    private static var widgetSettingsFileURL: URL {
        cliConfigDir.appendingPathComponent("widget.json")
    }

    static func loadSettings() -> GaugeSettings {
        if let data = try? Data(contentsOf: widgetSettingsFileURL),
           let decoded = try? JSONDecoder().decode(GaugeSettings.self, from: data),
           !decoded.serverURL.isEmpty {
            return decoded
        }
        if let data = defaults.data(forKey: settingsKey),
           let decoded = try? JSONDecoder().decode(GaugeSettings.self, from: data),
           !decoded.serverURL.isEmpty {
            return decoded
        }
        // Auto-discover server URL saved by `gauge host` / `usage-limits.mjs configure`.
        if let cliData = try? Data(contentsOf: cliAgentConfigURL),
           let obj = try? JSONSerialization.jsonObject(with: cliData) as? [String: Any],
           let url = obj["url"] as? String, !url.isEmpty {
            return GaugeSettings(serverURL: url, showSpend: true)
        }
        return .default
    }

    static func saveSettings(_ settings: GaugeSettings, token: String?) throws {
        let normalizedURL = try validateServerURL(settings.serverURL)
        let clean = GaugeSettings(serverURL: normalizedURL, showSpend: settings.showSpend)
        let encoded = try JSONEncoder().encode(clean)
        defaults.set(encoded, forKey: settingsKey)

        try? FileManager.default.createDirectory(at: cliConfigDir, withIntermediateDirectories: true)
        try? encoded.write(to: widgetSettingsFileURL, options: [.atomic])
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: widgetSettingsFileURL.path)

        if let token {
            let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
            if let host = URL(string: normalizedURL)?.host {
                if trimmed.isEmpty {
                    deleteKeychainToken(account: host)
                } else {
                    saveKeychainToken(account: host, token: trimmed)
                }
            }
        }
    }

    static func loadToken(for serverURL: String) -> String? {
        guard let url = URL(string: serverURL), let host = url.host else { return nil }
        let account = url.port.map { "\(host):\($0)" } ?? host
        if let token = readKeychainToken(account: account) ?? readKeychainToken(account: host) {
            return token
        }
        // Fallback to CLI agent.json file storage if Keychain wasn't used.
        if let cliData = try? Data(contentsOf: cliAgentConfigURL),
           let obj = try? JSONSerialization.jsonObject(with: cliData) as? [String: Any],
           let savedURL = obj["url"] as? String,
           URL(string: savedURL)?.host == host,
           let token = obj["token"] as? String, !token.isEmpty {
            return token
        }
        return nil
    }

    static func saveCachedPayload(_ payload: WidgetPayload) {
        if let data = try? JSONEncoder().encode(payload) {
            defaults.set(data, forKey: cacheKey)
        }
    }

    static func loadCachedPayload() -> WidgetPayload? {
        guard let data = defaults.data(forKey: cacheKey) else { return nil }
        return try? JSONDecoder().decode(WidgetPayload.self, from: data)
    }

    static func isLoopback(_ host: String) -> Bool {
        ["127.0.0.1", "localhost", "::1"].contains(host.lowercased())
    }

    static func validateServerURL(_ raw: String) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), let scheme = url.scheme?.lowercased(), let host = url.host else {
            throw NSError(domain: "AgentGauge", code: 1, userInfo: [NSLocalizedDescriptionKey: "Enter a valid URL (e.g. http://127.0.0.1:4789 or https://your-worker.workers.dev)."])
        }
        if scheme != "https" && !(scheme == "http" && isLoopback(host)) {
            throw NSError(domain: "AgentGauge", code: 2, userInfo: [NSLocalizedDescriptionKey: "Remote servers must use https:// (http:// is allowed only for localhost/127.0.0.1)."])
        }
        return trimmed.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
    }

    private static func saveKeychainToken(account: String, token: String) {
        let data = Data(token.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }

    private static func readKeychainToken(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data,
              let str = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !str.isEmpty else {
            return nil
        }
        return str
    }

    private static func deleteKeychainToken(account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}
