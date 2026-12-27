import Foundation

enum GaugeClientError: LocalizedError {
    case invalidURL
    case missingToken(String)
    case unauthorized
    case httpError(Int, String)

    var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "Invalid server URL."
        case .missingToken(let host):
            return "No read token saved for \(host). Add a limits:read or usage:read token in Settings."
        case .unauthorized:
            return "Unauthorized (HTTP 401). Check your Bearer token in Settings."
        case .httpError(let code, let message):
            return "Server error (HTTP \(code)): \(message)"
        }
    }
}

enum GaugeClient {
    static func fetchWidget(settings: GaugeSettings? = nil, forceRefresh: Bool = false) async throws -> WidgetPayload {
        let cfg = settings ?? GaugeConfigStore.loadSettings()
        let baseURL = try GaugeConfigStore.validateServerURL(cfg.serverURL)
        guard let parsed = URL(string: baseURL), let host = parsed.host else {
            throw GaugeClientError.invalidURL
        }
        let token = GaugeConfigStore.loadToken(for: baseURL)
        if !GaugeConfigStore.isLoopback(host) && (token == nil || token?.isEmpty == true) {
            throw GaugeClientError.missingToken(host)
        }

        let tz = TimeZone.current.identifier
        var components = URLComponents(string: "\(baseURL)/api/widget")
        var items = [URLQueryItem(name: "timeZone", value: tz)]
        if !cfg.showSpend { items.append(URLQueryItem(name: "spend", value: "0")) }
        if forceRefresh { items.append(URLQueryItem(name: "refresh", value: "1")) }
        components?.queryItems = items

        guard let widgetURL = components?.url else { throw GaugeClientError.invalidURL }
        let (data, status) = try await performGET(url: widgetURL, token: token)

        if status == 404 {
            // Backward compatibility with older servers that only expose /api/limits.
            guard let legacyURL = URL(string: "\(baseURL)/api/limits\(forceRefresh ? "?refresh=1" : "")") else {
                throw GaugeClientError.invalidURL
            }
            let (legacyData, legacyStatus) = try await performGET(url: legacyURL, token: token)
            try checkStatus(legacyStatus, data: legacyData)
            let legacy = try JSONDecoder().decode(LegacyLimitsResponse.self, from: legacyData)
            let converted = GaugeFormatting.fromLegacy(legacy)
            GaugeConfigStore.saveCachedPayload(converted)
            return converted
        }

        try checkStatus(status, data: data)
        let payload = try JSONDecoder().decode(WidgetPayload.self, from: data)
        GaugeConfigStore.saveCachedPayload(payload)
        return payload
    }

    private static func performGET(url: URL, token: String?) async throws -> (Data, Int) {
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token, !token.isEmpty {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        return (data, status)
    }

    private static func checkStatus(_ status: Int, data: Data) throws {
        if status == 401 { throw GaugeClientError.unauthorized }
        guard (200..<300).contains(status) else {
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
                ?? HTTPURLResponse.localizedString(forStatusCode: status)
            throw GaugeClientError.httpError(status, msg)
        }
    }
}
