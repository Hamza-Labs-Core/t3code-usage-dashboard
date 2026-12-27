using System;
using System.Diagnostics;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using AgentGauge.Core;
using AgentGauge.Desktop.Controls;
using Forms = System.Windows.Forms;

namespace AgentGauge.Desktop;

public partial class MainWindow : Window
{
    private readonly GaugeClient _client = new();
    private readonly DispatcherTimer _timer = new();
    private WidgetSettings _settings = new();
    private string? _token;
    private WidgetPayload? _lastPayload;
    private Forms.NotifyIcon? _tray;

    public MainWindow()
    {
        InitializeComponent();
        LoadSavedConfig();
        SetupTrayIcon();

        _timer.Interval = TimeSpan.FromMinutes(2);
        _timer.Tick += async (_, _) => await RefreshAsync(force: false);
        _timer.Start();

        Loaded += async (_, _) => await RefreshAsync(force: false);
        LocationChanged += (_, _) => SavePosition();
        Closing += (_, e) =>
        {
            e.Cancel = true;
            Hide();
        };
    }

    private void LoadSavedConfig()
    {
        (_settings, _token) = GaugeConfigStore.Load();
        Topmost = _settings.AlwaysOnTop;
        ApplySize(_settings.Size);
        if (_settings.WindowLeft is double left && _settings.WindowTop is double top)
        {
            WindowStartupLocation = WindowStartupLocation.Manual;
            Left = left;
            Top = top;
        }
        else
        {
            var area = SystemParameters.WorkArea;
            WindowStartupLocation = WindowStartupLocation.Manual;
            Left = Math.Max(area.Left + 16, area.Right - Width - 20);
            Top = area.Top + 20;
        }
        ServerHintText.Text = _settings.ServerUrl;
    }

    private void ApplySize(string size)
    {
        _settings.Size = size;
        Width = size switch
        {
            "compact" => 260,
            "expanded" => 400,
            _ => 372
        };
        if (_lastPayload is not null) RenderPayload(_lastPayload);
    }

    private void SavePosition()
    {
        if (!IsLoaded || WindowState != WindowState.Normal) return;
        _settings.WindowLeft = Left;
        _settings.WindowTop = Top;
        try { GaugeConfigStore.Save(_settings, null); } catch { }
    }

    private void SetupTrayIcon()
    {
        _tray = new Forms.NotifyIcon
        {
            Icon = System.Drawing.SystemIcons.Application,
            Text = "Agent Gauge",
            Visible = true
        };
        var menu = new Forms.ContextMenuStrip();
        menu.Items.Add("Show / Hide Widget", null, (_, _) => ToggleVisibility());
        menu.Items.Add("Refresh Now", null, async (_, _) => await RefreshAsync(force: true));
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add("Size: Compact", null, (_, _) => SetSizeAndSave("compact"));
        menu.Items.Add("Size: Medium", null, (_, _) => SetSizeAndSave("medium"));
        menu.Items.Add("Size: Expanded", null, (_, _) => SetSizeAndSave("expanded"));
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add("Open Dashboard", null, (_, _) => OpenDashboard());
        menu.Items.Add("Settings...", null, (_, _) => OpenSettings());
        menu.Items.Add("Quit", null, (_, _) => QuitApp());
        _tray.ContextMenuStrip = menu;
        _tray.DoubleClick += (_, _) => ToggleVisibility();
    }

    private void SetSizeAndSave(string size)
    {
        ApplySize(size);
        try { GaugeConfigStore.Save(_settings, null); } catch { }
    }

    private void ToggleVisibility()
    {
        if (IsVisible) Hide();
        else
        {
            Show();
            Activate();
        }
    }

    private async Task RefreshAsync(bool force)
    {
        try
        {
            var payload = await _client.FetchWidgetAsync(_settings.ServerUrl, _token, _settings.ShowSpend, force);
            _lastPayload = payload;
            ErrorBanner.Visibility = Visibility.Collapsed;
            RenderPayload(payload);
        }
        catch (Exception ex)
        {
            ErrorText.Text = ex.Message;
            ErrorBanner.Visibility = Visibility.Visible;
        }
    }

    private static SolidColorBrush BrushFromHex(string hex) =>
        new((Color)ColorConverter.ConvertFromString(hex));

    private void RenderPayload(WidgetPayload payload)
    {
        UpdatedText.Text = GaugeFormatting.RelativeUpdated(payload.SyncedAt ?? payload.ReadAt);
        TileGrid.Children.Clear();
        OverflowList.Children.Clear();

        int tileCount = _settings.Size == "compact" ? 2 : 4;
        TileGrid.Columns = Math.Max(1, Math.Min(tileCount, payload.Limits.Count));
        foreach (var acc in payload.Limits.Take(tileCount))
        {
            TileGrid.Children.Add(BuildTile(acc));
        }

        int overflowCount = _settings.Size == "expanded" ? 8 : (_settings.Size == "compact" ? 0 : 4);
        foreach (var acc in payload.Limits.Skip(tileCount).Take(overflowCount))
        {
            OverflowList.Children.Add(BuildRow(acc));
        }
        OverflowList.Visibility = OverflowList.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;

        if (_settings.ShowSpend && payload.Spend is not null)
        {
            TodaySpendText.Text = GaugeFormatting.Currency(payload.Spend.TodayUsd);
            WeekLabelText.Text = $"7 DAYS · {GaugeFormatting.Tokens(payload.Spend.WeekTokens)} TOK";
            WeekSpendText.Text = GaugeFormatting.Currency(payload.Spend.WeekUsd);
            SpendCard.Visibility = Visibility.Visible;
        }
        else
        {
            SpendCard.Visibility = Visibility.Collapsed;
        }

        var top = payload.Limits.FirstOrDefault(a => a.Available && a.PrimaryRemainingPercent is not null);
        if (_tray is not null)
        {
            _tray.Text = top is not null
                ? $"Agent Gauge · {top.Label} {top.PrimaryRemainingPercent}%"
                : "Agent Gauge";
        }
    }

    private Border BuildTile(WidgetAccount acc)
    {
        var reset = GaugeFormatting.ResetCountdown(acc.PrimaryResetsAt);
        var stack = new StackPanel { HorizontalAlignment = System.Windows.HorizontalAlignment.Center };
        stack.Children.Add(new GaugeArcControl
        {
            Width = 44,
            Height = 44,
            RemainingPercent = acc.PrimaryRemainingPercent,
            Exhausted = acc.Exhausted,
            HorizontalAlignment = System.Windows.HorizontalAlignment.Center
        });
        stack.Children.Add(new TextBlock
        {
            Text = acc.Label.Length > 12 ? acc.Label[..11] + "…" : acc.Label,
            Foreground = BrushFromHex(acc.Exhausted ? GaugeFormatting.InkSecondaryHex : GaugeFormatting.InkPrimaryHex),
            FontSize = 10,
            FontWeight = FontWeights.Medium,
            HorizontalAlignment = System.Windows.HorizontalAlignment.Center,
            Margin = new Thickness(0, 5, 0, 1)
        });
        stack.Children.Add(new TextBlock
        {
            Text = acc.Exhausted ? "Done" : (string.IsNullOrEmpty(reset) ? (acc.PrimaryWindowLabel ?? "—") : reset),
            Foreground = BrushFromHex(acc.Exhausted ? GaugeFormatting.AccentHex : GaugeFormatting.InkBodyHex),
            FontSize = 9,
            FontFamily = new FontFamily("Cascadia Mono, Consolas"),
            HorizontalAlignment = System.Windows.HorizontalAlignment.Center
        });

        return new Border
        {
            Background = BrushFromHex(GaugeFormatting.BgTileHex),
            BorderBrush = BrushFromHex(GaugeFormatting.BorderHex),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(4, 7, 4, 7),
            Margin = new Thickness(3, 0, 3, 0),
            Child = stack
        };
    }

    private Border BuildRow(WidgetAccount acc)
    {
        var statusHex = GaugeFormatting.StatusHex(acc.PrimaryRemainingPercent, acc.Exhausted);
        var reset = GaugeFormatting.ResetCountdown(acc.PrimaryResetsAt);
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(40) });

        var dot = new Ellipse { Width = 6, Height = 6, Fill = BrushFromHex(statusHex), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 7, 0) };
        Grid.SetColumn(dot, 0);
        grid.Children.Add(dot);

        var name = new TextBlock
        {
            Text = acc.Label,
            Foreground = BrushFromHex(acc.Exhausted ? GaugeFormatting.InkSecondaryHex : GaugeFormatting.InkPrimaryHex),
            FontSize = 11,
            FontWeight = FontWeights.Medium,
            TextTrimming = TextTrimming.CharacterEllipsis
        };
        Grid.SetColumn(name, 1);
        grid.Children.Add(name);

        if (!string.IsNullOrEmpty(reset))
        {
            var resetText = new TextBlock
            {
                Text = reset,
                Foreground = BrushFromHex(GaugeFormatting.InkBodyHex),
                FontSize = 10,
                FontFamily = new FontFamily("Cascadia Mono, Consolas"),
                Margin = new Thickness(6, 0, 6, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            Grid.SetColumn(resetText, 2);
            grid.Children.Add(resetText);
        }

        var pct = new TextBlock
        {
            Text = acc.PrimaryRemainingPercent is int p ? $"{p}%" : "—",
            Foreground = BrushFromHex(statusHex),
            FontSize = 11,
            FontWeight = FontWeights.SemiBold,
            FontFamily = new FontFamily("Cascadia Mono, Consolas"),
            HorizontalAlignment = System.Windows.HorizontalAlignment.Right
        };
        Grid.SetColumn(pct, 3);
        grid.Children.Add(pct);

        return new Border
        {
            Background = BrushFromHex(GaugeFormatting.BgTileHex),
            CornerRadius = new CornerRadius(5),
            Padding = new Thickness(8, 4, 8, 4),
            Margin = new Thickness(0, 2, 0, 2),
            Child = grid
        };
    }

    private void HeaderBar_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.LeftButton == MouseButtonState.Pressed) DragMove();
    }

    private async void Refresh_Click(object sender, RoutedEventArgs e) => await RefreshAsync(force: true);

    private void Settings_Click(object sender, RoutedEventArgs e) => OpenSettings();

    private void OpenDashboard_Click(object sender, RoutedEventArgs e) => OpenDashboard();

    private void OpenDashboard()
    {
        try
        {
            Process.Start(new ProcessStartInfo(_settings.ServerUrl) { UseShellExecute = true });
        }
        catch { }
    }

    private async void OpenSettings()
    {
        var dlg = new SettingsWindow(_settings, _token) { Owner = this };
        if (dlg.ShowDialog() == true)
        {
            LoadSavedConfig();
            await RefreshAsync(force: true);
        }
    }

    private void QuitApp()
    {
        _timer.Stop();
        if (_tray is not null)
        {
            _tray.Visible = false;
            _tray.Dispose();
        }
        _client.Dispose();
        System.Windows.Application.Current.Shutdown();
    }
}
