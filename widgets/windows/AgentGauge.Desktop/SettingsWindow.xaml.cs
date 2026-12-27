using System;
using System.Windows;
using AgentGauge.Core;
using Microsoft.Win32;

namespace AgentGauge.Desktop;

public partial class SettingsWindow : Window
{
    private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunValueName = "AgentGaugeWidget";
    private readonly WidgetSettings _settings;

    public SettingsWindow(WidgetSettings current, string? currentToken)
    {
        InitializeComponent();
        _settings = new WidgetSettings
        {
            ServerUrl = current.ServerUrl,
            ShowSpend = current.ShowSpend,
            Size = current.Size,
            AlwaysOnTop = current.AlwaysOnTop,
            WindowLeft = current.WindowLeft,
            WindowTop = current.WindowTop,
            TokenProtected = current.TokenProtected,
            TokenPlain = current.TokenPlain
        };

        ServerUrlBox.Text = current.ServerUrl;
        ShowSpendCheck.IsChecked = current.ShowSpend;
        AlwaysOnTopCheck.IsChecked = current.AlwaysOnTop;
        StartWithWindowsCheck.IsChecked = IsAutoStartEnabled();
        if (!string.IsNullOrEmpty(currentToken))
        {
            TokenBox.Password = currentToken;
        }
    }

    private static bool IsAutoStartEnabled()
    {
        if (!OperatingSystem.IsWindows()) return false;
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, false);
            return key?.GetValue(RunValueName) is string s && !string.IsNullOrWhiteSpace(s);
        }
        catch
        {
            return false;
        }
    }

    private static void SetAutoStart(bool enabled)
    {
        if (!OperatingSystem.IsWindows()) return;
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, true);
            if (key is null) return;
            if (enabled)
            {
                var exe = Environment.ProcessPath;
                if (!string.IsNullOrWhiteSpace(exe)) key.SetValue(RunValueName, $"\"{exe}\"");
            }
            else
            {
                key.DeleteValue(RunValueName, false);
            }
        }
        catch { }
    }

    private void UseLocal_Click(object sender, RoutedEventArgs e)
    {
        ServerUrlBox.Text = WidgetSettings.DefaultLocalUrl;
        TokenBox.Password = "";
    }

    private void Cancel_Click(object sender, RoutedEventArgs e)
    {
        DialogResult = false;
        Close();
    }

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        ValidationText.Visibility = Visibility.Collapsed;
        try
        {
            _settings.ServerUrl = ServerUrlBox.Text;
            _settings.ShowSpend = ShowSpendCheck.IsChecked == true;
            _settings.AlwaysOnTop = AlwaysOnTopCheck.IsChecked == true;
            GaugeConfigStore.Save(_settings, TokenBox.Password);
            SetAutoStart(StartWithWindowsCheck.IsChecked == true);
            DialogResult = true;
            Close();
        }
        catch (Exception ex)
        {
            ValidationText.Text = ex.Message;
            ValidationText.Visibility = Visibility.Visible;
        }
    }
}
