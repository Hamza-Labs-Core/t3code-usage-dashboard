import AppIntents
import SwiftUI
import WidgetKit

struct RefreshGaugeIntent: AppIntent {
    static let title: LocalizedStringResource = "Refresh Agent Gauge"
    static let description = IntentDescription("Fetches the latest AI provider limits and spend from your Agent Gauge server.")

    func perform() async throws -> some IntentResult {
        _ = try? await GaugeClient.fetchWidget(forceRefresh: true)
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}

struct GaugeEntry: TimelineEntry {
    let date: Date
    let payload: WidgetPayload?
    let error: String?
}

struct GaugeTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> GaugeEntry {
        GaugeEntry(date: Date(), payload: GaugeFormatting.sample, error: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (GaugeEntry) -> Void) {
        if context.isPreview {
            completion(GaugeEntry(date: Date(), payload: GaugeConfigStore.loadCachedPayload() ?? GaugeFormatting.sample, error: nil))
            return
        }
        Task {
            do {
                let payload = try await GaugeClient.fetchWidget(forceRefresh: false)
                completion(GaugeEntry(date: Date(), payload: payload, error: nil))
            } catch {
                completion(GaugeEntry(date: Date(), payload: GaugeConfigStore.loadCachedPayload(), error: error.localizedDescription))
            }
        }
    }

    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<GaugeEntry>) -> Void) {
        Task {
            let now = Date()
            let nextUpdate = Calendar.current.date(byAdding: .minute, value: 15, to: now) ?? now.addingTimeInterval(900)
            do {
                let payload = try await GaugeClient.fetchWidget(forceRefresh: false)
                let entry = GaugeEntry(date: now, payload: payload, error: nil)
                completion(Timeline(entries: [entry], policy: .after(nextUpdate)))
            } catch {
                let cached = GaugeConfigStore.loadCachedPayload()
                let entry = GaugeEntry(date: now, payload: cached, error: error.localizedDescription)
                let retry = now.addingTimeInterval(300)
                completion(Timeline(entries: [entry], policy: .after(retry)))
            }
        }
    }
}

struct AgentGaugeWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    let entry: GaugeEntry

    var body: some View {
        Group {
            if let payload = entry.payload, !payload.limits.isEmpty {
                switch family {
                case .systemSmall:
                    smallView(payload)
                case .systemLarge:
                    largeView(payload)
                default:
                    mediumView(payload)
                }
            } else {
                emptyView
            }
        }
        .containerBackground(GaugeTheme.bgWindow, for: .widget)
    }

    private func headerBar(title: String, updated: String?) -> some View {
        HStack(spacing: 5) {
            Image(systemName: "gauge.with.dots.needle.67percent")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(GaugeTheme.accent)
            Text(title)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(GaugeTheme.inkPrimary)
            Spacer()
            if let updated, !updated.isEmpty {
                Text(updated)
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(GaugeTheme.inkSecondary)
            }
            Button(intent: RefreshGaugeIntent()) {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(GaugeTheme.inkBody)
            }
            .buttonStyle(.plain)
        }
    }

    private func smallView(_ payload: WidgetPayload) -> some View {
        let top = Array(payload.limits.prefix(3))
        return VStack(alignment: .leading, spacing: 8) {
            headerBar(title: "Gauge", updated: nil)
            VStack(spacing: 6) {
                ForEach(top) { account in
                    let color = GaugeTheme.color(for: account.primaryRemainingPercent, exhausted: account.exhausted)
                    let reset = GaugeFormatting.resetCountdown(account.primaryResetsAt, now: entry.date)
                    HStack(spacing: 6) {
                        Circle().fill(color).frame(width: 6, height: 6)
                        Text(GaugeFormatting.shortLabel(account.label))
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(account.exhausted ? GaugeTheme.inkSecondary : GaugeTheme.inkPrimary)
                            .lineLimit(1)
                        Spacer()
                        Text(account.primaryRemainingPercent.map { "\($0)%" } ?? "—")
                            .font(.system(size: 11, weight: .semibold, design: .monospaced))
                            .foregroundStyle(color)
                    }
                    .overlay(alignment: .bottomTrailing) {
                        if !reset.isEmpty && top.count <= 2 {
                            Text(reset)
                                .font(.system(size: 8, design: .monospaced))
                                .foregroundStyle(GaugeTheme.inkSecondary)
                                .offset(y: 10)
                        }
                    }
                }
            }
            Spacer(minLength: 0)
            if let spend = payload.spend {
                HStack {
                    Text("Today")
                        .font(.system(size: 9))
                        .foregroundStyle(GaugeTheme.inkSecondary)
                    Spacer()
                    Text(GaugeFormatting.currency(spend.todayUsd))
                        .font(.system(size: 10, weight: .medium, design: .monospaced))
                        .foregroundStyle(GaugeTheme.statusGreen)
                }
                .padding(.top, 4)
            }
        }
    }

    private func mediumView(_ payload: WidgetPayload) -> some View {
        let topFour = Array(payload.limits.prefix(4))
        return VStack(alignment: .leading, spacing: 8) {
            headerBar(
                title: "Agent Gauge",
                updated: GaugeFormatting.relativeUpdated(payload.syncedAt ?? payload.readAt, now: entry.date)
            )
            HStack(spacing: 8) {
                ForEach(topFour) { account in
                    GaugeTileView(account: account, compact: true)
                }
            }
            if let spend = payload.spend {
                HStack(spacing: 12) {
                    Text("Today \(GaugeFormatting.currency(spend.todayUsd))")
                        .font(.system(size: 10, weight: .medium, design: .monospaced))
                        .foregroundStyle(GaugeTheme.inkPrimary)
                    Text("7d \(GaugeFormatting.currency(spend.weekUsd))")
                        .font(.system(size: 10, weight: .medium, design: .monospaced))
                        .foregroundStyle(GaugeTheme.statusGreen)
                    Spacer()
                    if let err = entry.error, !err.isEmpty {
                        Text("cached")
                            .font(.system(size: 9))
                            .foregroundStyle(GaugeTheme.accent)
                    }
                }
            }
        }
    }

    private func largeView(_ payload: WidgetPayload) -> some View {
        let topFour = Array(payload.limits.prefix(4))
        let rest = Array(payload.limits.dropFirst(4).prefix(6))
        return VStack(alignment: .leading, spacing: 10) {
            headerBar(
                title: "Agent Gauge",
                updated: GaugeFormatting.relativeUpdated(payload.syncedAt ?? payload.readAt, now: entry.date)
            )
            HStack(spacing: 8) {
                ForEach(topFour) { account in
                    GaugeTileView(account: account, compact: false)
                }
            }
            if !rest.isEmpty {
                VStack(spacing: 5) {
                    ForEach(rest) { account in
                        let color = GaugeTheme.color(for: account.primaryRemainingPercent, exhausted: account.exhausted)
                        let reset = GaugeFormatting.resetCountdown(account.primaryResetsAt, now: entry.date)
                        HStack(spacing: 8) {
                            Circle().fill(color).frame(width: 6, height: 6)
                            Text(account.label)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(account.exhausted ? GaugeTheme.inkSecondary : GaugeTheme.inkPrimary)
                                .lineLimit(1)
                            Spacer()
                            if !reset.isEmpty {
                                Text("resets \(reset)")
                                    .font(.system(size: 10, design: .monospaced))
                                    .foregroundStyle(GaugeTheme.inkBody)
                            }
                            Text(account.primaryRemainingPercent.map { "\($0)%" } ?? "—")
                                .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                .foregroundStyle(color)
                                .frame(width: 36, alignment: .trailing)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(GaugeTheme.bgTile)
                        .clipShape(RoundedRectangle(cornerRadius: 5))
                    }
                }
            }
            Spacer(minLength: 0)
            if let spend = payload.spend {
                HStack {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("TODAY").font(.system(size: 8, weight: .medium)).foregroundStyle(GaugeTheme.inkSecondary)
                        Text(GaugeFormatting.currency(spend.todayUsd))
                            .font(.system(size: 12, weight: .semibold, design: .monospaced))
                            .foregroundStyle(GaugeTheme.inkPrimary)
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 1) {
                        Text("7 DAYS · \(GaugeFormatting.tokens(spend.weekTokens)) TOK")
                            .font(.system(size: 8, weight: .medium)).foregroundStyle(GaugeTheme.inkSecondary)
                        Text(GaugeFormatting.currency(spend.weekUsd))
                            .font(.system(size: 12, weight: .semibold, design: .monospaced))
                            .foregroundStyle(GaugeTheme.statusGreen)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(GaugeTheme.bgCard)
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(GaugeTheme.border, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: 6))
            }
        }
    }

    private var emptyView: some View {
        VStack(alignment: .leading, spacing: 6) {
            headerBar(title: "Agent Gauge", updated: nil)
            Spacer()
            Text(entry.error ?? "Open the Agent Gauge menu bar app to connect your local or Cloudflare server.")
                .font(.system(size: 11))
                .foregroundStyle(GaugeTheme.inkBody)
                .lineLimit(4)
            Spacer()
        }
    }
}

@main
struct AgentGaugeWidgetBundle: WidgetBundle {
    var body: some Widget {
        AgentGaugeWidget()
    }
}

struct AgentGaugeWidget: Widget {
    let kind = "AgentGaugeWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: GaugeTimelineProvider()) { entry in
            AgentGaugeWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("Agent Gauge")
        .description("Live AI coding plan limits, reset timers, and spend from your Agent Gauge server.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}
