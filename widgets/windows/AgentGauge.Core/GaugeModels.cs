using System.Globalization;
using System.Text.Json.Serialization;

namespace AgentGauge.Core;

public sealed class WidgetPayload
{
    [JsonPropertyName("mode")] public string Mode { get; set; } = "local";
    [JsonPropertyName("readAt")] public string ReadAt { get; set; } = "";
    [JsonPropertyName("syncedAt")] public string? SyncedAt { get; set; }
    [JsonPropertyName("limits")] public List<WidgetAccount> Limits { get; set; } = new();
    [JsonPropertyName("spend")] public WidgetSpend? Spend { get; set; }
}

public sealed class WidgetAccount
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("provider")] public string Provider { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("available")] public bool Available { get; set; }
    [JsonPropertyName("exhausted")] public bool Exhausted { get; set; }
    [JsonPropertyName("stale")] public bool Stale { get; set; }
    [JsonPropertyName("checkedAt")] public string? CheckedAt { get; set; }
    [JsonPropertyName("primaryRemainingPercent")] public int? PrimaryRemainingPercent { get; set; }
    [JsonPropertyName("primaryWindowLabel")] public string? PrimaryWindowLabel { get; set; }
    [JsonPropertyName("primaryResetsAt")] public string? PrimaryResetsAt { get; set; }
    [JsonPropertyName("windows")] public List<WidgetWindow> Windows { get; set; } = new();
    [JsonPropertyName("unavailable")] public string? Unavailable { get; set; }
}

public sealed class WidgetWindow
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("kind")] public string Kind { get; set; } = "other";
    [JsonPropertyName("usedPercent")] public double UsedPercent { get; set; }
    [JsonPropertyName("remainingPercent")] public int RemainingPercent { get; set; }
    [JsonPropertyName("resetsAt")] public string? ResetsAt { get; set; }
}

public sealed class WidgetSpend
{
    [JsonPropertyName("todayUsd")] public double TodayUsd { get; set; }
    [JsonPropertyName("weekUsd")] public double WeekUsd { get; set; }
    [JsonPropertyName("todayTokens")] public long TodayTokens { get; set; }
    [JsonPropertyName("weekTokens")] public long WeekTokens { get; set; }
}

// Legacy /api/limits response for backward compatibility with older servers.
public sealed class LegacyLimitsResponse
{
    [JsonPropertyName("limits")] public List<LegacyAccount> Limits { get; set; } = new();
    [JsonPropertyName("readAt")] public string? ReadAt { get; set; }
    [JsonPropertyName("syncedAt")] public string? SyncedAt { get; set; }
}

public sealed class LegacyAccount
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("provider")] public string Provider { get; set; } = "";
    [JsonPropertyName("label")] public string? Label { get; set; }
    [JsonPropertyName("checkedAt")] public string? CheckedAt { get; set; }
    [JsonPropertyName("windows")] public List<LegacyWindow>? Windows { get; set; }
    [JsonPropertyName("unavailable")] public LegacyUnavailable? Unavailable { get; set; }
    [JsonPropertyName("stale")] public LegacyStale? Stale { get; set; }
}

public sealed class LegacyWindow
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("kind")] public string Kind { get; set; } = "other";
    [JsonPropertyName("usedPercent")] public double? UsedPercent { get; set; }
    [JsonPropertyName("resetsAt")] public string? ResetsAt { get; set; }
}

public sealed class LegacyUnavailable
{
    [JsonPropertyName("reason")] public string? Reason { get; set; }
    [JsonPropertyName("message")] public string? Message { get; set; }
}

public sealed class LegacyStale
{
    [JsonPropertyName("reason")] public string? Reason { get; set; }
}

public static class GaugeFormatting
{
    public const string BgPageHex = "#111113";
    public const string BgWindowHex = "#151517";
    public const string BgTileHex = "#1A1A1C";
    public const string BgCardHex = "#1B1B1D";
    public const string BorderHex = "#29292C";
    public const string TrackHex = "#2A2A2E";
    public const string InkPrimaryHex = "#F2F2F2";
    public const string InkBodyHex = "#888888";
    public const string InkSecondaryHex = "#777777";
    public const string AccentHex = "#FF6400";
    public const string StatusGreenHex = "#55B68F";
    public const string StatusYellowHex = "#C4B565";

    public static string StatusHex(int? remainingPercent, bool exhausted)
    {
        if (exhausted || remainingPercent is null || remainingPercent == 0) return InkSecondaryHex;
        if (remainingPercent < 20) return AccentHex;
        if (remainingPercent < 50) return StatusYellowHex;
        return StatusGreenHex;
    }

    public static string ResetCountdown(string? iso, DateTimeOffset? now = null)
    {
        if (string.IsNullOrWhiteSpace(iso)) return "";
        if (!DateTimeOffset.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var target))
            return "";
        var diff = target - (now ?? DateTimeOffset.UtcNow);
        if (diff <= TimeSpan.Zero) return "now";
        var mins = (int)Math.Round(diff.TotalMinutes);
        var days = mins / 1440;
        var hours = (mins % 1440) / 60;
        var remMins = mins % 60;
        if (days > 0) return $"{days}d {hours}h";
        if (hours > 0) return $"{hours}h {remMins}m";
        return $"{Math.Max(1, remMins)}m";
    }

    public static string RelativeUpdated(string? iso, DateTimeOffset? now = null)
    {
        if (string.IsNullOrWhiteSpace(iso)) return "";
        if (!DateTimeOffset.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var dt))
            return "";
        var secs = Math.Max(0, (int)((now ?? DateTimeOffset.UtcNow) - dt).TotalSeconds);
        if (secs < 60) return "just now";
        if (secs < 3600) return $"{secs / 60}m ago";
        if (secs < 86400) return $"{secs / 3600}h ago";
        return $"{secs / 86400}d ago";
    }

    public static string Currency(double usd) =>
        usd >= 1000
            ? string.Format(CultureInfo.InvariantCulture, "${0:0}", usd)
            : string.Format(CultureInfo.InvariantCulture, "${0:0.00}", usd);

    public static string Tokens(long count)
    {
        double d = count;
        if (d >= 1_000_000_000) return string.Format(CultureInfo.InvariantCulture, "{0:0.0}B", d / 1_000_000_000);
        if (d >= 1_000_000) return string.Format(CultureInfo.InvariantCulture, "{0:0.0}M", d / 1_000_000);
        if (d >= 1_000) return string.Format(CultureInfo.InvariantCulture, "{0:0}K", d / 1_000);
        return count.ToString(CultureInfo.InvariantCulture);
    }

    public static WidgetPayload FromLegacy(LegacyLimitsResponse legacy)
    {
        var list = new List<WidgetAccount>();
        foreach (var acc in legacy.Limits)
        {
            var wins = (acc.Windows ?? new()).Select(w =>
            {
                var used = Math.Clamp(w.UsedPercent ?? 0, 0, 100);
                var rem = Math.Max(0, (int)Math.Round(100 - used));
                return new WidgetWindow
                {
                    Id = w.Id,
                    Label = w.Label,
                    Kind = w.Kind,
                    UsedPercent = Math.Round(used, 1),
                    RemainingPercent = rem,
                    ResetsAt = w.ResetsAt
                };
            }).ToList();

            var weekly = wins.Where(w => w.Kind == "weekly").ToList();
            var overallWeekly = weekly.Where(w => w.Id == "seven_day" || string.Equals(w.Label.Trim(), "weekly", StringComparison.OrdinalIgnoreCase)).ToList();
            var weeklyExhausted = weekly.Count > 0 && (overallWeekly.Count > 0 ? overallWeekly.Any(w => w.RemainingPercent == 0) : weekly.All(w => w.RemainingPercent == 0));
            var monthly = wins.Where(w => w.Kind == "monthly" && !w.Label.Contains("mcp", StringComparison.OrdinalIgnoreCase)).ToList();
            var monthlyExhausted = monthly.Count > 0 && monthly.All(w => w.RemainingPercent == 0);
            var session = wins.Where(w => w.Kind == "session").ToList();
            var sessionExhausted = session.Count > 0 && session.All(w => w.RemainingPercent == 0);
            var exhausted = weeklyExhausted || monthlyExhausted;
            var available = wins.Count > 0 && !exhausted && !sessionExhausted;

            var primary =
                (weeklyExhausted ? (overallWeekly.FirstOrDefault(w => w.RemainingPercent == 0) ?? weekly.FirstOrDefault(w => w.RemainingPercent == 0)) : null)
                ?? (monthlyExhausted ? monthly.FirstOrDefault(w => w.RemainingPercent == 0) : null)
                ?? overallWeekly.FirstOrDefault()
                ?? weekly.FirstOrDefault()
                ?? monthly.FirstOrDefault()
                ?? session.FirstOrDefault()
                ?? wins.FirstOrDefault();

            list.Add(new WidgetAccount
            {
                Id = acc.Id,
                Provider = acc.Provider,
                Label = string.IsNullOrWhiteSpace(acc.Label) ? acc.Provider : acc.Label!,
                Available = available,
                Exhausted = exhausted,
                Stale = acc.Stale is not null,
                CheckedAt = acc.CheckedAt,
                PrimaryRemainingPercent = primary?.RemainingPercent,
                PrimaryWindowLabel = primary?.Label,
                PrimaryResetsAt = primary?.ResetsAt,
                Windows = wins,
                Unavailable = acc.Unavailable?.Message
            });
        }

        return new WidgetPayload
        {
            Mode = "remote",
            ReadAt = legacy.ReadAt ?? DateTimeOffset.UtcNow.ToString("O"),
            SyncedAt = legacy.SyncedAt,
            Limits = list,
            Spend = null
        };
    }
}
