import AppKit
import SwiftUI
import WidgetKit

@MainActor
final class GaugeViewModel: ObservableObject {
    @Published var payload: WidgetPayload?
    @Published var errorMessage: String?
    @Published var isLoading = false
    @Published var serverURL: String
    @Published var tokenInput: String = ""
    @Published var showSpend: Bool
    @Published var showSettings = false
    @Published var statusNote: String?

    private var timer: Timer?

    init() {
        let settings = GaugeConfigStore.loadSettings()
        self.serverURL = settings.serverURL
        self.showSpend = settings.showSpend
        self.payload = GaugeConfigStore.loadCachedPayload()
        Task { await refresh(force: false) }
        startAutoRefresh()
    }

    var menuBarLabel: String {
        guard let top = payload?.limits.first(where: { $0.available && $0.primaryRemainingPercent != nil }),
              let pct = top.primaryRemainingPercent else {
            return "Gauge"
        }
        return "\(pct)%"
    }

    func startAutoRefresh() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 120, repeats: true) { [weak self] _ in
            Task { @MainActor in
                await self?.refresh(force: false)
            }
        }
    }

    func refresh(force: Bool = true) async {
        isLoading = true
        errorMessage = nil
        do {
            let result = try await GaugeClient.fetchWidget(forceRefresh: force)
            self.payload = result
            WidgetCenter.shared.reloadAllTimelines()
        } catch {
            self.errorMessage = error.localizedDescription
        }
        isLoading = false
    }

    func saveSettings() async {
        statusNote = nil
        errorMessage = nil
        do {
            let tokenToSave: String? = tokenInput.isEmpty ? nil : tokenInput
            try GaugeConfigStore.saveSettings(
                GaugeSettings(serverURL: serverURL, showSpend: showSpend),
                token: tokenToSave
            )
            tokenInput = ""
            showSettings = false
            statusNote = "Saved"
            await refresh(force: true)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func openDashboard() {
        let urlStr = GaugeConfigStore.loadSettings().serverURL
        if let url = URL(string: urlStr) {
            NSWorkspace.shared.open(url)
        }
    }
}

@main
struct AgentGaugeApp: App {
    @StateObject private var model = GaugeViewModel()

    var body: some Scene {
        MenuBarExtra {
            PopoverContentView(model: model)
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "gauge.with.dots.needle.67percent")
                Text(model.menuBarLabel)
                    .monospacedDigit()
            }
        }
        .menuBarExtraStyle(.window)
    }
}

struct PopoverContentView: View {
    @ObservedObject var model: GaugeViewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            if model.showSettings {
                settingsPane
            } else {
                bodyContent
            }
            footer
        }
        .padding(14)
        .frame(width: 360)
        .background(GaugeTheme.bgWindow)
        .preferredColorScheme(.dark)
    }

    private var header: some View {
        HStack {
            HStack(spacing: 6) {
                Image(systemName: "gauge.with.dots.needle.67percent")
                    .foregroundStyle(GaugeTheme.accent)
                Text("Agent Gauge")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(GaugeTheme.inkPrimary)
            }
            Spacer()
            if model.isLoading {
                ProgressView()
                    .controlSize(.small)
                    .scaleEffect(0.75)
            }
            Button {
                Task { await model.refresh(force: true) }
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 11, weight: .medium))
            }
            .buttonStyle(.plain)
            .foregroundStyle(GaugeTheme.inkBody)
            .help("Refresh limits now")

            Button {
                model.showSettings.toggle()
            } label: {
                Image(systemName: model.showSettings ? "xmark" : "gearshape")
                    .font(.system(size: 11, weight: .medium))
            }
            .buttonStyle(.plain)
            .foregroundStyle(GaugeTheme.inkBody)
            .help("Server settings")
        }
    }

    @ViewBuilder
    private var bodyContent: some View {
        if let err = model.errorMessage {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(GaugeTheme.accent)
                    .font(.system(size: 11))
                Text(err)
                    .font(.system(size: 11))
                    .foregroundStyle(GaugeTheme.inkPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(GaugeTheme.bgCard)
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(GaugeTheme.accent.opacity(0.6), lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 6))
        }

        if let payload = model.payload, !payload.limits.isEmpty {
            let topFour = Array(payload.limits.prefix(4))
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: min(4, max(1, topFour.count))), spacing: 8) {
                ForEach(topFour) { account in
                    GaugeTileView(account: account, compact: true)
                }
            }

            if payload.limits.count > 4 {
                VStack(spacing: 4) {
                    ForEach(Array(payload.limits.dropFirst(4))) { account in
                        providerRow(account)
                    }
                }
            }

            if let spend = payload.spend {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("TODAY")
                            .font(.system(size: 9, weight: .medium))
                            .foregroundStyle(GaugeTheme.inkSecondary)
                        Text(GaugeFormatting.currency(spend.todayUsd))
                            .font(.system(size: 13, weight: .medium, design: .monospaced))
                            .foregroundStyle(GaugeTheme.inkPrimary)
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 2) {
                        Text("7 DAYS · \(GaugeFormatting.tokens(spend.weekTokens)) TOK")
                            .font(.system(size: 9, weight: .medium))
                            .foregroundStyle(GaugeTheme.inkSecondary)
                        Text(GaugeFormatting.currency(spend.weekUsd))
                            .font(.system(size: 13, weight: .medium, design: .monospaced))
                            .foregroundStyle(GaugeTheme.statusGreen)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(GaugeTheme.bgCard)
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(GaugeTheme.border, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: 6))
            }
        } else if !model.isLoading {
            Text("No provider limits reported yet. Start `gauge start` locally or configure your Cloudflare server in Settings.")
                .font(.system(size: 11))
                .foregroundStyle(GaugeTheme.inkBody)
                .padding(.vertical, 12)
        }
    }

    private func providerRow(_ account: WidgetAccount) -> some View {
        let reset = GaugeFormatting.resetCountdown(account.primaryResetsAt)
        let color = GaugeTheme.color(for: account.primaryRemainingPercent, exhausted: account.exhausted)
        return HStack(spacing: 8) {
            Circle()
                .fill(color)
                .frame(width: 6, height: 6)
            Text(account.label)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(account.exhausted ? GaugeTheme.inkSecondary : GaugeTheme.inkPrimary)
                .lineLimit(1)
            Spacer()
            if !reset.isEmpty {
                Text(reset)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(GaugeTheme.inkBody)
            }
            Text(account.primaryRemainingPercent.map { "\($0)%" } ?? "—")
                .font(.system(size: 11, weight: .medium, design: .monospaced))
                .foregroundStyle(color)
                .frame(width: 36, alignment: .trailing)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(GaugeTheme.bgTile)
        .clipShape(RoundedRectangle(cornerRadius: 5))
    }

    private var settingsPane: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Server URL")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(GaugeTheme.inkBody)
            TextField("http://127.0.0.1:4789 or https://...", text: $model.serverURL)
                .textFieldStyle(.roundedBorder)
                .font(.system(size: 11, design: .monospaced))

            Text("Read Token (for remote Cloudflare server)")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(GaugeTheme.inkBody)
            SecureField("ud_lim_... or ud_use_... (stored in Keychain)", text: $model.tokenInput)
                .textFieldStyle(.roundedBorder)
                .font(.system(size: 11, design: .monospaced))

            Toggle("Include spend summary (requires usage:read or local)", isOn: $model.showSpend)
                .font(.system(size: 11))
                .foregroundStyle(GaugeTheme.inkPrimary)

            HStack {
                Button("Use Local") {
                    model.serverURL = GaugeSettings.defaultLocalURL
                }
                .font(.system(size: 11))
                Spacer()
                Button("Save & Connect") {
                    Task { await model.saveSettings() }
                }
                .buttonStyle(.borderedProminent)
                .tint(GaugeTheme.accent)
                .font(.system(size: 11, weight: .medium))
            }
        }
        .padding(10)
        .background(GaugeTheme.bgCard)
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(GaugeTheme.border, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }

    private var footer: some View {
        HStack {
            if let payload = model.payload {
                Text("Updated \(GaugeFormatting.relativeUpdated(payload.syncedAt ?? payload.readAt))")
                    .font(.system(size: 10))
                    .foregroundStyle(GaugeTheme.inkSecondary)
            }
            Spacer()
            Button("Open Dashboard") {
                model.openDashboard()
            }
            .buttonStyle(.plain)
            .font(.system(size: 10, weight: .medium))
            .foregroundStyle(GaugeTheme.accent)

            Text("·").foregroundStyle(GaugeTheme.inkSecondary)

            Button("Quit") {
                NSApplication.shared.terminate(nil)
            }
            .buttonStyle(.plain)
            .font(.system(size: 10))
            .foregroundStyle(GaugeTheme.inkSecondary)
        }
    }
}
