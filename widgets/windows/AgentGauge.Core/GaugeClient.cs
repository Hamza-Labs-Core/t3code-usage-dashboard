using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;

namespace AgentGauge.Core;

public sealed class GaugeClient : IDisposable
{
    private readonly HttpClient _http;
    private readonly bool _ownsClient;

    public GaugeClient(HttpClient? httpClient = null)
    {
        _ownsClient = httpClient is null;
        _http = httpClient ?? new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
        {
            Timeout = TimeSpan.FromSeconds(12)
        };
    }

    public async Task<WidgetPayload> FetchWidgetAsync(
        string serverUrl,
        string? token = null,
        bool showSpend = true,
        bool forceRefresh = false,
        CancellationToken ct = default)
    {
        var baseUrl = GaugeConfigStore.ValidateServerUrl(serverUrl);
        var uri = new Uri(baseUrl);
        if (!GaugeConfigStore.IsLoopbackHost(uri.Host) && string.IsNullOrWhiteSpace(token))
        {
            throw new InvalidOperationException(
                $"No read token configured for {uri.Host}. Add a limits:read or usage:read token in Settings.");
        }

        var tz = Uri.EscapeDataString(TimeZoneInfo.Local.Id);
        var qs = $"timeZone={tz}" + (showSpend ? "" : "&spend=0") + (forceRefresh ? "&refresh=1" : "");
        var widgetUrl = $"{baseUrl}/api/widget?{qs}";

        using var response = await SendGetAsync(widgetUrl, token, ct);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            var legacyUrl = $"{baseUrl}/api/limits{(forceRefresh ? "?refresh=1" : "")}";
            using var legacyResp = await SendGetAsync(legacyUrl, token, ct);
            var legacyBody = await legacyResp.Content.ReadAsStringAsync(ct);
            EnsureSuccess(legacyResp.StatusCode, legacyBody);
            var legacy = JsonSerializer.Deserialize<LegacyLimitsResponse>(legacyBody)
                ?? throw new InvalidOperationException("Invalid JSON response from /api/limits.");
            return GaugeFormatting.FromLegacy(legacy);
        }

        var body = await response.Content.ReadAsStringAsync(ct);
        EnsureSuccess(response.StatusCode, body);
        return JsonSerializer.Deserialize<WidgetPayload>(body)
            ?? throw new InvalidOperationException("Invalid JSON response from /api/widget.");
    }

    private Task<HttpResponseMessage> SendGetAsync(string url, string? token, CancellationToken ct)
    {
        var req = new HttpRequestMessage(HttpMethod.Get, url);
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        if (!string.IsNullOrWhiteSpace(token))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token.Trim());
        }
        return _http.SendAsync(req, ct);
    }

    private static void EnsureSuccess(HttpStatusCode status, string body)
    {
        if (status == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("Unauthorized (HTTP 401). Check your Bearer token in Settings.");
        if ((int)status < 200 || (int)status >= 300)
        {
            string? msg = null;
            try
            {
                using var doc = JsonDocument.Parse(body);
                if (doc.RootElement.TryGetProperty("error", out var err)) msg = err.GetString();
            }
            catch { }
            throw new HttpRequestException($"Server error (HTTP {(int)status}): {msg ?? status.ToString()}");
        }
    }

    public void Dispose()
    {
        if (_ownsClient) _http.Dispose();
    }
}
