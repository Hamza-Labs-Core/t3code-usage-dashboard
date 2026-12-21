using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace AgentGauge.Core;

public sealed class WidgetSettings
{
    public const string DefaultLocalUrl = "http://127.0.0.1:4789";

    [JsonPropertyName("serverUrl")] public string ServerUrl { get; set; } = DefaultLocalUrl;
    [JsonPropertyName("showSpend")] public bool ShowSpend { get; set; } = true;
    [JsonPropertyName("size")] public string Size { get; set; } = "medium"; // compact | medium | expanded
    [JsonPropertyName("alwaysOnTop")] public bool AlwaysOnTop { get; set; } = false;
    [JsonPropertyName("windowLeft")] public double? WindowLeft { get; set; }
    [JsonPropertyName("windowTop")] public double? WindowTop { get; set; }
    [JsonPropertyName("tokenProtected")] public string? TokenProtected { get; set; }
    [JsonPropertyName("tokenPlain")] public string? TokenPlain { get; set; }
}

public static class GaugeConfigStore
{
    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };

    public static string DefaultConfigDir()
    {
        var env = Environment.GetEnvironmentVariable("USAGE_DASHBOARD_CONFIG_DIR");
        if (!string.IsNullOrWhiteSpace(env)) return Path.GetFullPath(env);
        if (OperatingSystem.IsWindows())
        {
            var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(localAppData, "agent-gauge");
        }
        var xdg = Environment.GetEnvironmentVariable("XDG_CONFIG_HOME");
        var baseDir = !string.IsNullOrWhiteSpace(xdg)
            ? xdg
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config");
        return Path.Combine(baseDir, "usage-dashboard");
    }

    public static bool IsLoopbackHost(string host) =>
        host.Equals("127.0.0.1", StringComparison.OrdinalIgnoreCase)
        || host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
        || host.Equals("::1", StringComparison.OrdinalIgnoreCase)
        || host.Equals("[::1]", StringComparison.OrdinalIgnoreCase);

    public static string ValidateServerUrl(string raw)
    {
        var trimmed = (raw ?? "").Trim();
        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri) || string.IsNullOrWhiteSpace(uri.Host))
            throw new ArgumentException("Enter a valid URL (e.g. http://127.0.0.1:4789 or https://your-worker.workers.dev).");
        var scheme = uri.Scheme.ToLowerInvariant();
        if (scheme != "https" && !(scheme == "http" && IsLoopbackHost(uri.Host)))
            throw new ArgumentException("Remote servers must use https:// (http:// is allowed only for localhost/127.0.0.1).");
        if (!string.IsNullOrEmpty(uri.UserInfo))
            throw new ArgumentException("Server URL must not embed credentials.");
        return trimmed.TrimEnd('/');
    }

    public static (WidgetSettings Settings, string? Token) Load(string? configDir = null)
    {
        var dir = configDir ?? DefaultConfigDir();
        var file = Path.Combine(dir, "windows-widget.json");
        if (File.Exists(file))
        {
            try
            {
                var parsed = JsonSerializer.Deserialize<WidgetSettings>(File.ReadAllText(file));
                if (parsed is not null && !string.IsNullOrWhiteSpace(parsed.ServerUrl))
                {
                    var token = UnprotectToken(parsed.TokenProtected) ?? parsed.TokenPlain;
                    return (parsed, string.IsNullOrWhiteSpace(token) ? null : token);
                }
            }
            catch
            {
                // Fall through to CLI config discovery.
            }
        }

        // Auto-discover server URL + token saved by `gauge host` / `usage-limits.mjs configure`.
        var cliDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config", "usage-dashboard");
        var cliAgent = Path.Combine(cliDir, "agent.json");
        if (File.Exists(cliAgent))
        {
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(cliAgent));
                var url = doc.RootElement.TryGetProperty("url", out var u) ? u.GetString() : null;
                var tok = doc.RootElement.TryGetProperty("token", out var t) ? t.GetString() : null;
                if (!string.IsNullOrWhiteSpace(url))
                {
                    return (new WidgetSettings { ServerUrl = url }, string.IsNullOrWhiteSpace(tok) ? null : tok);
                }
            }
            catch
            {
                // Ignore malformed CLI config.
            }
        }

        return (new WidgetSettings(), null);
    }

    public static void Save(WidgetSettings settings, string? token, string? configDir = null)
    {
        settings.ServerUrl = ValidateServerUrl(settings.ServerUrl);
        if (token is not null)
        {
            var trimmed = token.Trim();
            if (trimmed.Length == 0)
            {
                settings.TokenProtected = null;
                settings.TokenPlain = null;
            }
            else if (OperatingSystem.IsWindows())
            {
                settings.TokenProtected = ProtectTokenWindows(trimmed);
                settings.TokenPlain = null;
            }
            else
            {
                settings.TokenProtected = null;
                settings.TokenPlain = trimmed;
            }
        }

        var dir = configDir ?? DefaultConfigDir();
        Directory.CreateDirectory(dir);
        var file = Path.Combine(dir, "windows-widget.json");
        var tmp = $"{file}.{Environment.ProcessId}.tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(settings, JsonOpts));
        File.Move(tmp, file, overwrite: true);
    }

    // Native Windows DPAPI (CryptProtectData / CryptUnprotectData) without requiring external NuGet packages.
    [StructLayout(LayoutKind.Sequential)]
    private struct DATA_BLOB { public int cbData; public IntPtr pbData; }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptProtectData(
        ref DATA_BLOB pDataIn, string? szDataDescr, IntPtr pOptionalEntropy,
        IntPtr pvReserved, IntPtr pPromptStruct, int dwFlags, out DATA_BLOB pDataOut);

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptUnprotectData(
        ref DATA_BLOB pDataIn, IntPtr ppszDataDescr, IntPtr pOptionalEntropy,
        IntPtr pvReserved, IntPtr pPromptStruct, int dwFlags, out DATA_BLOB pDataOut);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr hMem);

    private static string? ProtectTokenWindows(string plain)
    {
        if (!OperatingSystem.IsWindows()) return null;
        var bytes = Encoding.UTF8.GetBytes(plain);
        var inBlob = new DATA_BLOB { cbData = bytes.Length, pbData = Marshal.AllocHGlobal(bytes.Length) };
        try
        {
            Marshal.Copy(bytes, 0, inBlob.pbData, bytes.Length);
            if (!CryptProtectData(ref inBlob, "AgentGaugeToken", IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, out var outBlob))
                return null;
            try
            {
                var protectedBytes = new byte[outBlob.cbData];
                Marshal.Copy(outBlob.pbData, protectedBytes, 0, outBlob.cbData);
                return Convert.ToBase64String(protectedBytes);
            }
            finally
            {
                LocalFree(outBlob.pbData);
            }
        }
        finally
        {
            Marshal.FreeHGlobal(inBlob.pbData);
        }
    }

    private static string? UnprotectToken(string? b64)
    {
        if (string.IsNullOrWhiteSpace(b64) || !OperatingSystem.IsWindows()) return null;
        try
        {
            var bytes = Convert.FromBase64String(b64);
            var inBlob = new DATA_BLOB { cbData = bytes.Length, pbData = Marshal.AllocHGlobal(bytes.Length) };
            try
            {
                Marshal.Copy(bytes, 0, inBlob.pbData, bytes.Length);
                if (!CryptUnprotectData(ref inBlob, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, out var outBlob))
                    return null;
                try
                {
                    var plainBytes = new byte[outBlob.cbData];
                    Marshal.Copy(outBlob.pbData, plainBytes, 0, outBlob.cbData);
                    return Encoding.UTF8.GetString(plainBytes);
                }
                finally
                {
                    LocalFree(outBlob.pbData);
                }
            }
            finally
            {
                Marshal.FreeHGlobal(inBlob.pbData);
            }
        }
        catch
        {
            return null;
        }
    }
}
