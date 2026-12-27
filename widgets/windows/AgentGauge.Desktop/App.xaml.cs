using System;
using System.Linq;
using System.Windows;
using AgentGauge.Core;

namespace AgentGauge.Desktop;

public partial class App : System.Windows.Application
{
    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        if (e.Args.Any(a => a.Equals("--print-adaptive-card", StringComparison.OrdinalIgnoreCase)))
        {
            var size = e.Args.SkipWhile(a => !a.Equals("--size", StringComparison.OrdinalIgnoreCase)).Skip(1).FirstOrDefault() ?? "medium";
            var (settings, token) = GaugeConfigStore.Load();
            try
            {
                using var client = new GaugeClient();
                var payload = await client.FetchWidgetAsync(settings.ServerUrl, token, settings.ShowSpend);
                Console.WriteLine(AdaptiveCardBuilder.BuildJson(payload, size));
            }
            catch (Exception ex)
            {
                Console.WriteLine(AdaptiveCardBuilder.BuildJson(null, size, ex.Message));
            }
            Shutdown(0);
            return;
        }

        var window = new MainWindow();
        MainWindow = window;
        window.Show();
    }
}
