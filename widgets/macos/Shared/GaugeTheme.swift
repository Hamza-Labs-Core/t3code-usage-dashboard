import SwiftUI

// Exact Agent Gauge visual tokens from site/public/index.html.
enum GaugeTheme {
    static let bgPage = Color(hex: 0x111113)
    static let bgWindow = Color(hex: 0x151517)
    static let bgTile = Color(hex: 0x1A1A1C)
    static let bgCard = Color(hex: 0x1B1B1D)
    static let border = Color(hex: 0x29292C)
    static let track = Color(hex: 0x2A2A2E)

    static let inkPrimary = Color(hex: 0xF2F2F2)
    static let inkBody = Color(hex: 0x888888)
    static let inkSecondary = Color(hex: 0x777777)

    static let accent = Color(hex: 0xFF6400)
    static let statusGreen = Color(hex: 0x55B68F)
    static let statusYellow = Color(hex: 0xC4B565)
    static let statusTeal = Color(hex: 0x52B8A2)

    static func color(for remainingPercent: Int?, exhausted: Bool) -> Color {
        if exhausted { return inkSecondary }
        guard let rem = remainingPercent else { return inkSecondary }
        if rem == 0 { return inkSecondary }
        if rem < 20 { return accent }
        if rem < 50 { return statusYellow }
        return statusGreen
    }
}

extension Color {
    init(hex: UInt32, opacity: Double = 1.0) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255.0,
            green: Double((hex >> 8) & 0xFF) / 255.0,
            blue: Double(hex & 0xFF) / 255.0,
            opacity: opacity
        )
    }
}

struct GaugeArcView: View {
    let remainingPercent: Int?
    let exhausted: Bool
    var size: CGFloat = 46
    var lineWidth: CGFloat = 3.2

    private var fraction: Double {
        guard let rem = remainingPercent, !exhausted else { return 0 }
        return min(1, max(0, Double(rem) / 100.0))
    }

    private var arcColor: Color {
        GaugeTheme.color(for: remainingPercent, exhausted: exhausted)
    }

    var body: some View {
        ZStack {
            Circle()
                .trim(from: 0, to: 0.75)
                .stroke(GaugeTheme.track, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                .rotationEffect(.degrees(135))

            if fraction > 0 {
                Circle()
                    .trim(from: 0, to: 0.75 * fraction)
                    .stroke(arcColor, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                    .rotationEffect(.degrees(135))
            }

            Text(remainingPercent.map { "\($0)%" } ?? "—")
                .font(.system(size: size * 0.27, weight: .medium, design: .monospaced))
                .foregroundStyle(exhausted ? GaugeTheme.inkSecondary : GaugeTheme.inkPrimary)
                .minimumScaleFactor(0.7)
        }
        .frame(width: size, height: size)
    }
}

struct GaugeTileView: View {
    let account: WidgetAccount
    var compact: Bool = false

    var body: some View {
        let reset = GaugeFormatting.resetCountdown(account.primaryResetsAt)
        VStack(spacing: compact ? 4 : 6) {
            GaugeArcView(
                remainingPercent: account.primaryRemainingPercent,
                exhausted: account.exhausted,
                size: compact ? 40 : 48,
                lineWidth: compact ? 2.8 : 3.2
            )
            Text(GaugeFormatting.shortLabel(account.label))
                .font(.system(size: compact ? 10 : 11, weight: .medium))
                .foregroundStyle(account.exhausted ? GaugeTheme.inkSecondary : GaugeTheme.inkPrimary)
                .lineLimit(1)
            Text(account.exhausted ? "Done" : (reset.isEmpty ? (account.primaryWindowLabel ?? "—") : reset))
                .font(.system(size: compact ? 9 : 10, design: .monospaced))
                .foregroundStyle(account.exhausted ? GaugeTheme.accent : GaugeTheme.inkBody)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, compact ? 6 : 8)
        .padding(.horizontal, 4)
        .background(GaugeTheme.bgTile)
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(GaugeTheme.border, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }
}
