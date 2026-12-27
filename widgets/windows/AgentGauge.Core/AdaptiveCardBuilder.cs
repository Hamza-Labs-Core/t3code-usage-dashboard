using System.Text.Json;

namespace AgentGauge.Core;

// Generates valid Windows 11 Widgets Board Adaptive Card v1.5 JSON for Small, Medium, and Large sizes.
public static class AdaptiveCardBuilder
{
    public static string BuildJson(WidgetPayload? payload, string size = "medium", string? error = null, DateTimeOffset? now = null)
    {
        var body = new List<object>();
        var updated = payload is not null ? GaugeFormatting.RelativeUpdated(payload.SyncedAt ?? payload.ReadAt, now) : "";

        body.Add(new
        {
            type = "ColumnSet",
            columns = new object[]
            {
                new
                {
                    type = "Column",
                    width = "stretch",
                    items = new object[]
                    {
                        new { type = "TextBlock", text = "Agent Gauge", weight = "Bolder", size = "Medium", wrap = false }
                    }
                },
                new
                {
                    type = "Column",
                    width = "auto",
                    items = new object[]
                    {
                        new { type = "TextBlock", text = string.IsNullOrEmpty(updated) ? "" : updated, isSubtle = true, size = "Small", horizontalAlignment = "Right" }
                    }
                }
            }
        });

        if (payload is null || payload.Limits.Count == 0)
        {
            body.Add(new
            {
                type = "TextBlock",
                text = error ?? "Connect Agent Gauge to your local or Cloudflare server.",
                wrap = true,
                isSubtle = true,
                spacing = "Medium"
            });
        }
        else
        {
            var limitCount = size.ToLowerInvariant() switch
            {
                "small" => 3,
                "large" => 8,
                _ => 4
            };
            var rows = payload.Limits.Take(limitCount).ToList();
            foreach (var acc in rows)
            {
                var pct = acc.PrimaryRemainingPercent is int p ? $"{p}%" : "—";
                var reset = GaugeFormatting.ResetCountdown(acc.PrimaryResetsAt, now);
                var statusColor = acc.Exhausted ? "Attention"
                    : acc.PrimaryRemainingPercent is int rem && rem < 20 ? "Attention"
                    : acc.PrimaryRemainingPercent is int rem2 && rem2 < 50 ? "Warning"
                    : "Good";

                body.Add(new
                {
                    type = "ColumnSet",
                    spacing = "Small",
                    columns = new object[]
                    {
                        new
                        {
                            type = "Column",
                            width = "stretch",
                            items = new object[]
                            {
                                new { type = "TextBlock", text = acc.Label, weight = "Bolder", size = "Small", wrap = false }
                            }
                        },
                        new
                        {
                            type = "Column",
                            width = "auto",
                            items = new object[]
                            {
                                new { type = "TextBlock", text = acc.Exhausted ? "Done" : reset, isSubtle = true, size = "Small", fontType = "Monospace" }
                            }
                        },
                        new
                        {
                            type = "Column",
                            width = "48px",
                            items = new object[]
                            {
                                new { type = "TextBlock", text = pct, weight = "Bolder", size = "Small", color = statusColor, fontType = "Monospace", horizontalAlignment = "Right" }
                            }
                        }
                    }
                });
            }

            if (payload.Spend is not null)
            {
                body.Add(new
                {
                    type = "ColumnSet",
                    spacing = "Medium",
                    separator = true,
                    columns = new object[]
                    {
                        new
                        {
                            type = "Column",
                            width = "stretch",
                            items = new object[]
                            {
                                new { type = "TextBlock", text = $"Today {GaugeFormatting.Currency(payload.Spend.TodayUsd)}", size = "Small", fontType = "Monospace" }
                            }
                        },
                        new
                        {
                            type = "Column",
                            width = "auto",
                            items = new object[]
                            {
                                new { type = "TextBlock", text = $"7d {GaugeFormatting.Currency(payload.Spend.WeekUsd)}", size = "Small", color = "Good", fontType = "Monospace", horizontalAlignment = "Right" }
                            }
                        }
                    }
                });
            }
        }

        var card = new Dictionary<string, object>
        {
            ["type"] = "AdaptiveCard",
            ["$schema"] = "http://adaptivecards.io/schemas/adaptive-card.json",
            ["version"] = "1.5",
            ["body"] = body,
            ["actions"] = new object[]
            {
                new { type = "Action.Execute", title = "Refresh", verb = "refresh" }
            }
        };

        return JsonSerializer.Serialize(card, new JsonSerializerOptions { WriteIndented = true });
    }
}
