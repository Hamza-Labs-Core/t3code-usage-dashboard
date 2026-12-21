import Foundation

struct WidgetPayload: Codable, Sendable {
    let mode: String
    let readAt: String
    let syncedAt: String?
    let limits: [WidgetAccount]
    let spend: WidgetSpend?
}

struct WidgetAccount: Codable, Identifiable, Sendable {
    let id: String
    let provider: String
    let label: String
    let available: Bool
    let exhausted: Bool
    let stale: Bool
    let checkedAt: String?
    let primaryRemainingPercent: Int?
    let primaryWindowLabel: String?
    let primaryResetsAt: String?
    let windows: [WidgetWindow]
    let unavailable: String?
}

struct WidgetWindow: Codable, Identifiable, Sendable {
    let id: String
    let label: String
    let kind: String
    let usedPercent: Double
    let remainingPercent: Int
    let resetsAt: String?
}

struct WidgetSpend: Codable, Sendable {
    let todayUsd: Double
    let weekUsd: Double
    let todayTokens: Int
    let weekTokens: Int
}

// Fallback structs for older servers exposing /api/limits only.
struct LegacyLimitsResponse: Codable, Sendable {
    let limits: [LegacyAccount]
    let readAt: String?
    let syncedAt: String?
}

struct LegacyAccount: Codable, Sendable {
    let id: String
    let provider: String
    let label: String?
    let checkedAt: String?
    let windows: [LegacyWindow]?
    let unavailable: LegacyUnavailable?
    let stale: LegacyStale?
}

struct LegacyWindow: Codable, Sendable {
    let id: String
    let label: String
    let kind: String
    let usedPercent: Double?
    let resetsAt: String?
}

struct LegacyUnavailable: Codable, Sendable {
    let reason: String?
    let message: String?
}

struct LegacyStale: Codable, Sendable {
    let reason: String?
}

enum GaugeFormatting {
    static func parseISO(_ value: String?) -> Date? {
        guard let value, !value.isEmpty else { return nil }
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFrac.date(from: value) { return d }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: value)
    }

    static func resetCountdown(_ iso: String?, now: Date = Date()) -> String {
        guard let date = parseISO(iso) else { return "" }
        let diff = date.timeIntervalSince(now)
        if diff <= 0 { return "now" }
        let mins = Int(round(diff / 60))
        let days = mins / 1440
        let hours = (mins % 1440) / 60
        let remMins = mins % 60
        if days > 0 { return "\(days)d \(hours)h" }
        if hours > 0 { return "\(hours)h \(remMins)m" }
        return "\(max(1, remMins))m"
    }

    static func shortLabel(_ label: String) -> String {
        if label.count <= 13 { return label }
        return String(label.prefix(12)) + "…"
    }

    static func currency(_ usd: Double) -> String {
        if usd >= 1000 {
            return String(format: "$%.0f", usd)
        }
        return String(format: "$%.2f", usd)
    }

    static func tokens(_ count: Int) -> String {
        let d = Double(count)
        if d >= 1_000_000_000 { return String(format: "%.1fB", d / 1_000_000_000) }
        if d >= 1_000_000 { return String(format: "%.1fM", d / 1_000_000) }
        if d >= 1_000 { return String(format: "%.0fK", d / 1_000) }
        return "\(count)"
    }

    static func relativeUpdated(_ iso: String?, now: Date = Date()) -> String {
        guard let date = parseISO(iso) else { return "" }
        let diff = max(0, Int(now.timeIntervalSince(date)))
        if diff < 60 { return "just now" }
        if diff < 3600 { return "\(diff / 60)m ago" }
        if diff < 86400 { return "\(diff / 3600)h ago" }
        return "\(diff / 86400)d ago"
    }

    static func fromLegacy(_ legacy: LegacyLimitsResponse) -> WidgetPayload {
        let mapped: [WidgetAccount] = legacy.limits.map { acc in
            let wins: [WidgetWindow] = (acc.windows ?? []).map { w in
                let used = min(100, max(0, w.usedPercent ?? 0))
                let rem = max(0, Int(round(100 - used)))
                return WidgetWindow(id: w.id, label: w.label, kind: w.kind, usedPercent: used, remainingPercent: rem, resetsAt: w.resetsAt)
            }
            let weekly = wins.filter { $0.kind == "weekly" }
            let overallWeekly = weekly.filter { $0.id == "seven_day" || $0.label.caseInsensitiveCompare("weekly") == .orderedSame }
            let weeklyExhausted = !weekly.isEmpty && (!overallWeekly.isEmpty ? overallWeekly.contains { $0.remainingPercent == 0 } : weekly.allSatisfy { $0.remainingPercent == 0 })
            let monthly = wins.filter { $0.kind == "monthly" && !$0.label.localizedCaseInsensitiveContains("mcp") }
            let monthlyExhausted = !monthly.isEmpty && monthly.allSatisfy { $0.remainingPercent == 0 }
            let session = wins.filter { $0.kind == "session" }
            let sessionExhausted = !session.isEmpty && session.allSatisfy { $0.remainingPercent == 0 }
            let exhausted = weeklyExhausted || monthlyExhausted
            let available = !wins.isEmpty && !exhausted && !sessionExhausted
            let primary =
                (weeklyExhausted ? (overallWeekly.first { $0.remainingPercent == 0 } ?? weekly.first { $0.remainingPercent == 0 }) : nil)
                ?? (monthlyExhausted ? monthly.first { $0.remainingPercent == 0 } : nil)
                ?? overallWeekly.first
                ?? weekly.first
                ?? monthly.first
                ?? session.first
                ?? wins.first

            return WidgetAccount(
                id: acc.id,
                provider: acc.provider,
                label: acc.label ?? acc.provider,
                available: available,
                exhausted: exhausted,
                stale: acc.stale != nil,
                checkedAt: acc.checkedAt,
                primaryRemainingPercent: primary?.remainingPercent,
                primaryWindowLabel: primary?.label,
                primaryResetsAt: primary?.resetsAt,
                windows: wins,
                unavailable: acc.unavailable?.message
            )
        }
        return WidgetPayload(
            mode: "remote",
            readAt: legacy.readAt ?? ISO8601DateFormatter().string(from: Date()),
            syncedAt: legacy.syncedAt,
            limits: mapped,
            spend: nil
        )
    }

    static let sample = WidgetPayload(
        mode: "local",
        readAt: ISO8601DateFormatter().string(from: Date()),
        syncedAt: nil,
        limits: [
            WidgetAccount(
                id: "t3:antigravity", provider: "antigravity", label: "Antigravity",
                available: true, exhausted: false, stale: false, checkedAt: nil,
                primaryRemainingPercent: 86, primaryWindowLabel: "Weekly",
                primaryResetsAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600 * 30)),
                windows: [], unavailable: nil
            ),
            WidgetAccount(
                id: "t3:codex", provider: "codex", label: "Codex",
                available: true, exhausted: false, stale: false, checkedAt: nil,
                primaryRemainingPercent: 69, primaryWindowLabel: "Weekly",
                primaryResetsAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600 * 96)),
                windows: [], unavailable: nil
            ),
            WidgetAccount(
                id: "t3:opencode", provider: "opencode", label: "OpenCode",
                available: true, exhausted: false, stale: false, checkedAt: nil,
                primaryRemainingPercent: 99, primaryWindowLabel: "Go · Weekly",
                primaryResetsAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600 * 64)),
                windows: [], unavailable: nil
            ),
            WidgetAccount(
                id: "t3:claudeAgent", provider: "claude", label: "Claude",
                available: true, exhausted: false, stale: false, checkedAt: nil,
                primaryRemainingPercent: 45, primaryWindowLabel: "Weekly",
                primaryResetsAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600 * 22)),
                windows: [], unavailable: nil
            ),
        ],
        spend: WidgetSpend(todayUsd: 18.40, weekUsd: 112.60, todayTokens: 4_820_000, weekTokens: 31_500_000)
    )
}
