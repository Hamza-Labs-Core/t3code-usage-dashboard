using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using AgentGauge.Core;

int passed = 0;

void Assert(bool condition, string message)
{
    if (!condition) throw new Exception($"Assertion failed: {message}");
}

async Task RunTest(string name, Func<Task> test)
{
    await test();
    passed++;
    Console.WriteLine($"  PASS  {name}");
}

static int FreePort()
{
    var l = new TcpListener(IPAddress.Loopback, 0);
    l.Start();
    int port = ((IPEndPoint)l.LocalEndpoint).Port;
    l.Stop();
    return port;
}

await RunTest("ValidateServerUrl enforces HTTPS on remote hosts and allows loopback HTTP", () =>
{
    Assert(GaugeConfigStore.ValidateServerUrl("http://127.0.0.1:4789/") == "http://127.0.0.1:4789", "loopback http allowed");
    Assert(GaugeConfigStore.ValidateServerUrl("https://gauge.example.com/") == "https://gauge.example.com", "https allowed");
    bool threw = false;
    try { GaugeConfigStore.ValidateServerUrl("http://gauge.example.com"); } catch (ArgumentException) { threw = true; }
    Assert(threw, "remote http must throw");
    return Task.CompletedTask;
});

await RunTest("GaugeConfigStore round-trips settings and token cleanly", () =>
{
    var dir = Path.Combine(Path.GetTempPath(), "agent-gauge-win-test-" + Guid.NewGuid().ToString("N"));
    try
    {
        var s = new WidgetSettings { ServerUrl = "https://gauge.example.com", ShowSpend = false, Size = "expanded", AlwaysOnTop = true };
        GaugeConfigStore.Save(s, "ud_lim_testtoken123", dir);
        var (loaded, token) = GaugeConfigStore.Load(dir);
        Assert(loaded.ServerUrl == "https://gauge.example.com", "url preserved");
        Assert(!loaded.ShowSpend && loaded.Size == "expanded" && loaded.AlwaysOnTop, "flags preserved");
        Assert(token == "ud_lim_testtoken123", "token preserved");
    }
    finally
    {
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
    }
    return Task.CompletedTask;
});

await RunTest("AdaptiveCardBuilder produces valid v1.5 JSON with provider limits and spend", () =>
{
    var now = DateTimeOffset.Parse("2026-12-20T12:00:00Z");
    var payload = new WidgetPayload
    {
        Mode = "cloudflare",
        ReadAt = now.ToString("O"),
        Limits =
        {
            new WidgetAccount { Id = "t3:codex", Provider = "codex", Label = "Codex", Available = true, PrimaryRemainingPercent = 72, PrimaryResetsAt = now.AddHours(30).ToString("O") },
            new WidgetAccount { Id = "t3:claude", Provider = "claude", Label = "Claude", Available = false, Exhausted = true, PrimaryRemainingPercent = 0, PrimaryResetsAt = now.AddHours(10).ToString("O") }
        },
        Spend = new WidgetSpend { TodayUsd = 14.5, WeekUsd = 88.25, TodayTokens = 1_200_000, WeekTokens = 9_400_000 }
    };
    var json = AdaptiveCardBuilder.BuildJson(payload, "medium", null, now);
    using var doc = JsonDocument.Parse(json);
    Assert(doc.RootElement.GetProperty("type").GetString() == "AdaptiveCard", "AdaptiveCard type");
    Assert(doc.RootElement.GetProperty("version").GetString() == "1.5", "AdaptiveCard 1.5");
    Assert(json.Contains("Codex") && json.Contains("72%") && json.Contains("$14.50") && json.Contains("$88.25"), "contains limits and spend");
    return Task.CompletedTask;
});

await RunTest("GaugeClient fetches /api/widget with Bearer auth and falls back to /api/limits on 404", async () =>
{
    int port = FreePort();
    using var listener = new HttpListener();
    listener.Prefixes.Add($"http://127.0.0.1:{port}/");
    listener.Start();

    bool serveLegacyOnly = false;
    string? lastAuth = null;
    var serverTask = Task.Run(async () =>
    {
        for (int i = 0; i < 3; i++)
        {
            var ctx = await listener.GetContextAsync();
            lastAuth = ctx.Request.Headers["Authorization"];
            if (ctx.Request.Url!.AbsolutePath == "/api/widget" && !serveLegacyOnly)
            {
                var body = JsonSerializer.Serialize(new WidgetPayload
                {
                    Mode = "local",
                    ReadAt = DateTimeOffset.UtcNow.ToString("O"),
                    Limits = { new WidgetAccount { Id = "t3:codex", Provider = "codex", Label = "Codex", Available = true, PrimaryRemainingPercent = 81 } },
                    Spend = new WidgetSpend { TodayUsd = 4.2, WeekUsd = 29.0, TodayTokens = 500_000, WeekTokens = 3_000_000 }
                });
                var buf = Encoding.UTF8.GetBytes(body);
                ctx.Response.StatusCode = 200;
                ctx.Response.ContentType = "application/json";
                await ctx.Response.OutputStream.WriteAsync(buf);
                ctx.Response.Close();
            }
            else if (ctx.Request.Url!.AbsolutePath == "/api/widget" && serveLegacyOnly)
            {
                ctx.Response.StatusCode = 404;
                ctx.Response.Close();
            }
            else if (ctx.Request.Url!.AbsolutePath == "/api/limits")
            {
                var body = """{"limits":[{"id":"kimi:default","provider":"kimi","label":"Kimi Code","windows":[{"id":"monthly","label":"Monthly","kind":"monthly","usedPercent":100}]}],"readAt":"2026-12-20T12:00:00Z"}""";
                var buf = Encoding.UTF8.GetBytes(body);
                ctx.Response.StatusCode = 200;
                ctx.Response.ContentType = "application/json";
                await ctx.Response.OutputStream.WriteAsync(buf);
                ctx.Response.Close();
            }
        }
    });

    using var client = new GaugeClient();
    var p1 = await client.FetchWidgetAsync($"http://127.0.0.1:{port}", "ud_use_demo");
    Assert(lastAuth == "Bearer ud_use_demo", "bearer header sent");
    Assert(p1.Limits.Count == 1 && p1.Limits[0].PrimaryRemainingPercent == 81 && p1.Spend?.TodayUsd == 4.2, "parsed /api/widget");

    serveLegacyOnly = true;
    var p2 = await client.FetchWidgetAsync($"http://127.0.0.1:{port}", "ud_lim_demo");
    Assert(p2.Limits.Count == 1 && p2.Limits[0].Exhausted && !p2.Limits[0].Available, "legacy monthly-exhausted parsed");

    await serverTask;
});

Console.WriteLine($"All {passed} Windows Core tests passed.");
