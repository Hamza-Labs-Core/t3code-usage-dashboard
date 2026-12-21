using System;
using System.Globalization;
using System.Windows;
using System.Windows.Media;
using AgentGauge.Core;

namespace AgentGauge.Desktop.Controls;

// Custom WPF 270-degree circular arc gauge matching Agent Gauge's visual system.
public sealed class GaugeArcControl : FrameworkElement
{
    public static readonly DependencyProperty RemainingPercentProperty = DependencyProperty.Register(
        nameof(RemainingPercent), typeof(int?), typeof(GaugeArcControl),
        new FrameworkPropertyMetadata(null, FrameworkPropertyMetadataOptions.AffectsRender));

    public static readonly DependencyProperty ExhaustedProperty = DependencyProperty.Register(
        nameof(Exhausted), typeof(bool), typeof(GaugeArcControl),
        new FrameworkPropertyMetadata(false, FrameworkPropertyMetadataOptions.AffectsRender));

    public static readonly DependencyProperty StrokeThicknessProperty = DependencyProperty.Register(
        nameof(StrokeThickness), typeof(double), typeof(GaugeArcControl),
        new FrameworkPropertyMetadata(3.2, FrameworkPropertyMetadataOptions.AffectsRender));

    public int? RemainingPercent
    {
        get => (int?)GetValue(RemainingPercentProperty);
        set => SetValue(RemainingPercentProperty, value);
    }

    public bool Exhausted
    {
        get => (bool)GetValue(ExhaustedProperty);
        set => SetValue(ExhaustedProperty, value);
    }

    public double StrokeThickness
    {
        get => (double)GetValue(StrokeThicknessProperty);
        set => SetValue(StrokeThicknessProperty, value);
    }

    private static SolidColorBrush BrushFromHex(string hex)
    {
        var color = (Color)ColorConverter.ConvertFromString(hex);
        var brush = new SolidColorBrush(color);
        brush.Freeze();
        return brush;
    }

    private static Geometry BuildArcGeometry(Point center, double radius, double startDeg, double sweepDeg)
    {
        double startRad = startDeg * Math.PI / 180.0;
        double endRad = (startDeg + sweepDeg) * Math.PI / 180.0;
        var start = new Point(center.X + radius * Math.Cos(startRad), center.Y + radius * Math.Sin(startRad));
        var end = new Point(center.X + radius * Math.Cos(endRad), center.Y + radius * Math.Sin(endRad));
        bool isLarge = sweepDeg > 180.0;

        var fig = new PathFigure { StartPoint = start, IsClosed = false, IsFilled = false };
        fig.Segments.Add(new ArcSegment(end, new Size(radius, radius), 0, isLarge, SweepDirection.Clockwise, true));
        var geo = new PathGeometry();
        geo.Figures.Add(fig);
        geo.Freeze();
        return geo;
    }

    protected override void OnRender(DrawingContext dc)
    {
        base.OnRender(dc);
        double size = Math.Min(ActualWidth, ActualHeight);
        if (size <= 4) return;

        var center = new Point(ActualWidth / 2.0, ActualHeight / 2.0);
        double radius = (size - StrokeThickness) / 2.0;

        var trackPen = new Pen(BrushFromHex(GaugeFormatting.TrackHex), StrokeThickness)
        {
            StartLineCap = PenLineCap.Round,
            EndLineCap = PenLineCap.Round
        };
        trackPen.Freeze();
        dc.DrawGeometry(null, trackPen, BuildArcGeometry(center, radius, 135.0, 270.0));

        double fraction = !Exhausted && RemainingPercent is int p ? Math.Clamp(p / 100.0, 0.0, 1.0) : 0.0;
        if (fraction > 0.005)
        {
            var fillBrush = BrushFromHex(GaugeFormatting.StatusHex(RemainingPercent, Exhausted));
            var fillPen = new Pen(fillBrush, StrokeThickness)
            {
                StartLineCap = PenLineCap.Round,
                EndLineCap = PenLineCap.Round
            };
            fillPen.Freeze();
            dc.DrawGeometry(null, fillPen, BuildArcGeometry(center, radius, 135.0, 270.0 * fraction));
        }

        string label = RemainingPercent is int val ? $"{val}%" : "—";
        var textBrush = BrushFromHex(Exhausted ? GaugeFormatting.InkSecondaryHex : GaugeFormatting.InkPrimaryHex);
        var typeface = new Typeface(new FontFamily("Cascadia Mono, Consolas, Courier New"), FontStyles.Normal, FontWeights.Medium, FontStretches.Normal);
        var ft = new FormattedText(
            label,
            System.Globalization.CultureInfo.InvariantCulture,
            FlowDirection.LeftToRight,
            typeface,
            Math.Max(9.0, size * 0.25),
            textBrush,
            VisualTreeHelper.GetDpi(this).PixelsPerDip);
        dc.DrawText(ft, new Point(center.X - ft.Width / 2.0, center.Y - ft.Height / 2.0));
    }
}
