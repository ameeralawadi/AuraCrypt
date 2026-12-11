namespace AuraCrypt.Setup
{
    using System;
    using System.Collections.Generic;
    using System.Diagnostics;
    using System.IO;
    using System.Windows;
    using System.Windows.Controls;
    using System.Windows.Input;
    using System.Windows.Media;
    using System.Windows.Media.Imaging;
    using System.Windows.Navigation;
    using Microsoft.Win32;
    using Ellipse = System.Windows.Shapes.Ellipse;
    using Path = System.Windows.Shapes.Path;
    using WixToolset.BootstrapperApplicationApi;

    public partial class MainWindow : Window
    {
        /// <summary>Light values for the shared design tokens; dark values live in MainWindow.xaml.</summary>
        private static readonly Dictionary<string, string> LightColors = new Dictionary<string, string>
        {
            { "Bg", "#FAFAFA" },
            { "Side", "#F4F4F5" },
            { "S1", "#FFFFFF" },
            { "S2", "#F1F1F3" },
            { "Hover", "#EBEBED" },
            { "Line", "#E4E4E7" },
            { "Line2", "#D4D4D8" },
            { "Tx", "#18181B" },
            { "Tx2", "#52525B" },
            { "Tx3", "#6B6B73" },
            { "Pri", "#18181B" },
            { "OnPri", "#FAFAFA" },
            { "Ok", "#10A37F" },
            { "Okt", "#0B7A5F" },
            { "OkBg", "#1A10A37F" },
            { "Warn", "#A16207" },
            { "WarnBg", "#12CA8A04" },
            { "WarnLn", "#59CA8A04" },
            { "Bad", "#DC2626" },
            { "BadT", "#B91C1C" },
            { "BadBg", "#0FDC2626" },
            { "BadLn", "#59DC2626" },
            { "Ul", "#A1A1AA" },
            { "Logo", "#0A0A0B" },
        };

        private readonly SetupApplication setup;
        private bool busy;
        private bool winFspPresent;
        private string errorDetails = "";
        private int exitCode;

        public MainWindow(SetupApplication setup)
        {
            this.setup = setup;
            this.InitializeComponent();
            this.ApplyWindowsTheme();
            this.VersionText.Text = "Version " + setup.Variable("WixBundleVersion");
            // Alt+F4 or closing from the taskbar must end setup the same way as the Close button.
            this.Closing += (sender, e) =>
            {
                e.Cancel = true;
                if (this.busy) this.OnCancelClick(sender, null);
                else this.setup.Exit(this.exitCode);
            };
        }

        private static Brush Res(string key) => (Brush)Application.Current.MainWindow?.FindResource(key) ?? Brushes.White;
        private Brush Brush(string key) => (Brush)this.FindResource(key);

        /// <summary>Dark is the default; when Windows is in light mode swap every token for its light value.</summary>
        private void ApplyWindowsTheme()
        {
            bool light = false;
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                {
                    if (key != null && key.GetValue("AppsUseLightTheme") is int value) light = value != 0;
                }
            }
            catch (Exception)
            {
                light = false;
            }
            if (!light) return;
            foreach (var pair in LightColors)
                this.Resources[pair.Key] = new SolidColorBrush((Color)ColorConverter.ConvertFromString(pair.Value));
        }

        private void Show(FrameworkElement screen)
        {
            foreach (FrameworkElement s in new FrameworkElement[] { this.WelcomeScreen, this.OptionsScreen, this.ProgressScreen, this.DoneScreen, this.ErrorScreen, this.MaintenanceScreen })
                s.Visibility = s == screen ? Visibility.Visible : Visibility.Collapsed;
        }

        private void SetSteps(int current, string currentLabel = null, bool maintenance = false)
        {
            this.Steps.Children.Clear();
            if (maintenance)
            {
                bool done = string.Equals(currentLabel, "Done", StringComparison.OrdinalIgnoreCase);
                bool error = string.Equals(currentLabel, "Stopped", StringComparison.OrdinalIgnoreCase);
                this.AddStep(1, "Repair or uninstall", done, !done && !error, error);
                return;
            }

            bool isError = string.Equals(currentLabel, "Install stopped", StringComparison.OrdinalIgnoreCase);
            bool allDone = current >= 4;
            string[] names = { "Welcome", "Options", isError ? "Install stopped" : "Install", "Finish" };
            for (int i = 0; i < names.Length; i++)
            {
                int n = i + 1;
                bool done = allDone || n < current;
                bool isCurrent = !allDone && n == current;
                bool isErrorStep = isCurrent && isError;
                this.AddStep(n, names[i], done, isCurrent && !isErrorStep, isErrorStep);
            }
        }

        private void AddStep(int number, string label, bool done, bool current, bool error)
        {
            bool emphasis = current || error;
            var dot = new Border
            {
                Width = 20,
                Height = 20,
                CornerRadius = new CornerRadius(10),
                BorderThickness = new Thickness(done ? 0 : (current || error ? 1.5 : 1)),
                BorderBrush = done ? Brushes.Transparent : error ? this.Brush("BadT") : current ? this.Brush("Pri") : this.Brush("Line2"),
                Background = done ? this.Brush("Pri") : Brushes.Transparent,
                Margin = new Thickness(0, 0, 12, 0),
                VerticalAlignment = VerticalAlignment.Center,
            };
            dot.Child = done
                ? (UIElement)new Path { Data = (Geometry)this.FindResource("CheckIcon"), Stroke = this.Brush("OnPri"), Style = (Style)this.FindResource("IconPath"), StrokeThickness = 2, Width = 11, Height = 11 }
                : new TextBlock
                {
                    Text = error ? "!" : number.ToString(),
                    FontFamily = (FontFamily)this.FindResource("MonoFont"),
                    FontSize = 11,
                    FontWeight = FontWeights.Medium,
                    Foreground = error ? this.Brush("BadT") : current ? this.Brush("Pri") : this.Brush("Tx3"),
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center,
                };

            var row = new StackPanel { Orientation = Orientation.Horizontal, Height = 36, Margin = new Thickness(0, 0, 0, 2) };
            row.Children.Add(dot);
            row.Children.Add(new TextBlock
            {
                Text = label,
                VerticalAlignment = VerticalAlignment.Center,
                FontSize = 14,
                Foreground = emphasis ? this.Brush("Tx") : done ? this.Brush("Tx2") : this.Brush("Tx3"),
                FontWeight = emphasis ? FontWeights.Medium : FontWeights.Normal,
            });
            this.Steps.Children.Add(row);
        }

        /// <summary>Detect has run by now, so these include any choices carried over from a previous install.</summary>
        private void LoadChoices()
        {
            this.FolderText.Text = this.setup.Format("[InstallFolder]");
            this.DesktopCheck.IsChecked = this.setup.Variable("DesktopShortcut") != "0";
            this.StartMenuCheck.IsChecked = this.setup.Variable("StartMenuShortcut") != "0";
        }

        internal void ShowStart(bool installed, bool winFspPresent, LaunchAction requested)
        {
            this.LoadChoices();
            this.winFspPresent = winFspPresent;
            this.WinFspState.Text = winFspPresent ? "Already installed" : "Will be installed";
            if (installed || requested == LaunchAction.Uninstall)
            {
                this.MaintenanceLead.Text = "Version " + this.setup.Variable("WixBundleVersion") + " is on this PC. Choose what to do.";
                this.UninstallChoice.IsChecked = requested == LaunchAction.Uninstall;
                this.RepairChoice.IsChecked = requested != LaunchAction.Uninstall;
                this.UpdateMaintenancePrimary();
                this.SetSteps(1, maintenance: true);
                this.Show(this.MaintenanceScreen);
                return;
            }
            this.SetSteps(1);
            this.Show(this.WelcomeScreen);
        }

        private bool AppIsRunning(TextBlock notice)
        {
            bool running = SetupApplication.AppIsRunning();
            notice.Text = "Exit AuraCrypt first: right-click its icon near the clock and choose Exit. An open vault is locked safely.";
            notice.Visibility = running ? Visibility.Visible : Visibility.Collapsed;
            return running;
        }

        internal void BeginAutomatic(LaunchAction action, bool winFspPresent)
        {
            this.winFspPresent = winFspPresent;
            this.LoadChoices(); // Begin writes these back, so without this /passive would lose the chosen folder
            this.Begin(action);
        }

        private void Begin(LaunchAction action)
        {
            this.setup.Engine.SetVariableString("InstallFolder", this.FolderText.Text, false);
            this.setup.Engine.SetVariableNumeric("DesktopShortcut", this.DesktopCheck.IsChecked == true ? 1 : 0);
            this.setup.Engine.SetVariableNumeric("StartMenuShortcut", this.StartMenuCheck.IsChecked == true ? 1 : 0);
            this.busy = true;
            this.CancelButton.IsEnabled = true;
            this.CancelButton.Content = "Cancel";
            this.SetProgress(0);
            this.ProgressTitle.Text = action == LaunchAction.Uninstall ? "Removing AuraCrypt" : action == LaunchAction.Repair ? "Repairing AuraCrypt" : "Installing AuraCrypt";
            this.Tasks.Children.Clear();
            if (action == LaunchAction.Install)
                this.AddTask(SetupApplication.WinFspPackage, "WinFsp drive driver", this.winFspPresent ? "done" : "pending", this.winFspPresent ? "Already installed" : null);
            this.AddTask(
                SetupApplication.AppPackage,
                action == LaunchAction.Uninstall ? "Remove AuraCrypt app and shortcuts" : action == LaunchAction.Repair ? "Repair AuraCrypt app and shortcuts" : "AuraCrypt app and shortcuts",
                "pending",
                null);
            this.SetSteps(action == LaunchAction.Install ? 3 : 1, action == LaunchAction.Install ? null : "Working", action != LaunchAction.Install);
            this.Show(this.ProgressScreen);
            this.setup.Start(action);
        }

        private void AddTask(string id, string label, string state, string note)
        {
            var row = new DockPanel { Tag = id, Margin = new Thickness(0, 0, 0, 12), LastChildFill = true };
            var iconHost = new Grid { Width = 16, Height = 16, Margin = new Thickness(0, 0, 10, 0), VerticalAlignment = VerticalAlignment.Center };
            var noteText = new TextBlock { Text = note ?? "", FontSize = 12, Foreground = this.Brush("Tx3"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 0, 0) };
            var text = new TextBlock { Text = label, FontSize = 14, VerticalAlignment = VerticalAlignment.Center };
            DockPanel.SetDock(iconHost, Dock.Left);
            DockPanel.SetDock(noteText, Dock.Right);
            row.Children.Add(iconHost);
            row.Children.Add(noteText);
            row.Children.Add(text);
            this.Tasks.Children.Add(row);
            this.SetTaskState(row, state);
        }

        private void SetTaskState(DockPanel row, string state)
        {
            var icon = (Grid)row.Children[0];
            var text = (TextBlock)row.Children[2];
            icon.Children.Clear();
            if (state == "done")
            {
                icon.Children.Add(new Path { Data = (Geometry)this.FindResource("CheckIcon"), Stroke = this.Brush("Tx"), Style = (Style)this.FindResource("IconPath"), StrokeThickness = 2, Width = 15, Height = 15 });
                text.Foreground = this.Brush("Tx3");
                text.FontWeight = FontWeights.Normal;
            }
            else if (state == "active")
            {
                icon.Children.Add(new Ellipse { Stroke = this.Brush("Line2"), StrokeThickness = 2, Width = 16, Height = 16 });
                icon.Children.Add(new Path { Data = Geometry.Parse("M8,0.8 A7.2,7.2 0 0 1 15.2,8"), Stroke = this.Brush("Pri"), StrokeThickness = 2, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round });
                text.Foreground = this.Brush("Tx");
                text.FontWeight = FontWeights.Medium;
            }
            else
            {
                icon.Children.Add(new Ellipse { Stroke = this.Brush("Line2"), StrokeThickness = 1.5, Width = 16, Height = 16 });
                text.Foreground = this.Brush("Tx3");
                text.FontWeight = FontWeights.Normal;
            }
        }

        private DockPanel Task(string id)
        {
            foreach (DockPanel row in this.Tasks.Children) if ((string)row.Tag == id) return row;
            return null;
        }

        internal void PackageStarted(string id)
        {
            var row = this.Task(id);
            if (row != null) { this.SetTaskState(row, "active"); this.ProgressCaption.Text = ((TextBlock)row.Children[2]).Text; }
        }

        internal void PackageFinished(string id, bool ok)
        {
            var row = this.Task(id);
            if (row != null && ok) this.SetTaskState(row, "done");
        }

        internal void SetProgress(int percent)
        {
            percent = Math.Max(0, Math.Min(100, percent));
            this.Progress.Value = percent;
            this.PercentText.Text = percent + "%";
        }

        internal void ShowResult(LaunchAction action, int status, bool restartRequired)
        {
            this.busy = false;
            this.exitCode = status;
            if (SetupApplication.Succeeded(status))
            {
                bool removed = action == LaunchAction.Uninstall;
                this.DoneTitle.Text = removed ? "AuraCrypt was removed" : action == LaunchAction.Repair ? "AuraCrypt was repaired" : "AuraCrypt is ready";
                this.DoneLead.Text = restartRequired ? "Restart your PC to finish setup."
                    : removed ? "Your vaults, file key and backups are still on this PC." : "Open it from the Start menu or the desktop shortcut.";
                this.Summary.Children.Clear();
                if (action == LaunchAction.Install)
                {
                    this.AddSummary("App and encryption engine installed");
                    this.AddSummary(this.winFspPresent ? "WinFsp drive driver already installed" : "WinFsp drive driver installed");
                    if (this.DesktopCheck.IsChecked == true || this.StartMenuCheck.IsChecked == true) this.AddSummary("Shortcuts added");
                }
                this.OpenNowCheck.Visibility = removed || restartRequired ? Visibility.Collapsed : Visibility.Visible;
                this.OpenNowCheck.IsChecked = this.OpenAfterCheck.IsChecked == true;
                this.FinishButton.Content = removed ? "Close" : "Finish";
                if (action == LaunchAction.Install) this.SetSteps(4);
                else this.SetSteps(1, "Done", maintenance: true);
                this.Show(this.DoneScreen);
                return;
            }

            int code = status & 0xFFFF;
            bool declined = code == 1223, cancelled = declined || code == 1602; // 1223: permission prompt declined; 1602: Cancel chosen
            bool appRunning = status == SetupApplication.AppRunningStatus;
            this.ErrorTitle.Text = cancelled ? "Setup was cancelled" : action == LaunchAction.Uninstall ? "AuraCrypt couldn\u2019t be removed" : action == LaunchAction.Repair ? "Repair couldn\u2019t finish" : "Setup couldn\u2019t finish";
            this.ErrorLead.Text = action == LaunchAction.Install
                ? "AuraCrypt wasn\u2019t installed. Your files and any existing vaults weren\u2019t touched."
                : "Nothing was removed. Your vaults, file key and backups were not touched.";
            this.ErrorHeading.Text = appRunning ? "AuraCrypt is running" : declined ? "Windows didn\u2019t get permission to continue"
                : cancelled ? "You cancelled setup" : code == 1618 ? "Another installation is running" : "The installation stopped";
            this.ErrorBody.Text = appRunning ? "Right-click the AuraCrypt icon near the clock and choose Exit. An open vault is locked safely. Then choose Try again."
                : declined ? "Choose Try again and allow the Windows prompt."
                : cancelled ? "Choose Try again whenever you\u2019re ready."
                : code == 1618 ? "Wait for it to finish, then choose Try again."
                : "Choose Try again. If it keeps failing, restart your PC and run setup again.";
            this.ErrorCode.Text = string.Format("Error 0x{0:X8}", status);
            this.errorDetails = string.Format("AuraCrypt setup {0}: error 0x{1:X8}. Log: {2}", action, status, this.setup.Variable("WixBundleLog"));
            if (action == LaunchAction.Install) this.SetSteps(3, "Install stopped");
            else this.SetSteps(1, "Stopped", maintenance: true);
            this.Show(this.ErrorScreen);
        }

        private void AddSummary(string text)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 10) };
            row.Children.Add(new Path { Data = (Geometry)this.FindResource("CheckIcon"), Stroke = this.Brush("Tx"), Style = (Style)this.FindResource("IconPath"), StrokeThickness = 2.4, Width = 15, Height = 15, Margin = new Thickness(0, 0, 10, 0) });
            row.Children.Add(new TextBlock { Text = text, Foreground = this.Brush("Tx2"), FontSize = 14, VerticalAlignment = VerticalAlignment.Center });
            this.Summary.Children.Add(row);
        }

        private void UpdateMaintenancePrimary()
        {
            if (this.ContinueButton == null) return;
            bool uninstall = this.UninstallChoice != null && this.UninstallChoice.IsChecked == true;
            this.ContinueButton.Content = uninstall ? "Uninstall" : "Repair";
            this.ContinueButton.Style = (Style)this.FindResource(uninstall ? "DestructiveButton" : "PrimaryButton");
        }

        private void OnMaintenanceChoiceChanged(object sender, RoutedEventArgs e) => this.UpdateMaintenancePrimary();

        private void OnTitleBarDrag(object sender, MouseButtonEventArgs e) { if (e.ButtonState == MouseButtonState.Pressed) this.DragMove(); }
        private void OnMinimizeClick(object sender, RoutedEventArgs e) => this.WindowState = WindowState.Minimized;

        private void OnCloseClick(object sender, RoutedEventArgs e)
        {
            if (this.busy) { this.OnCancelClick(sender, e); return; }
            this.setup.Exit(this.exitCode);
        }

        private void OnCancelClick(object sender, RoutedEventArgs e)
        {
            this.setup.RequestCancel();
            this.CancelButton.IsEnabled = false;
            this.CancelButton.Content = "Cancelling\u2026";
        }

        private void OnInstallClick(object sender, RoutedEventArgs e)
        {
            if (this.AppIsRunning(this.WelcomeNotice)) { this.Show(this.WelcomeScreen); return; }
            this.Begin(LaunchAction.Install);
        }

        private void OnOptionsClick(object sender, RoutedEventArgs e) { this.SetSteps(2); this.Show(this.OptionsScreen); }
        private void OnBackClick(object sender, RoutedEventArgs e) { this.SetSteps(1); this.Show(this.WelcomeScreen); }

        private void OnChangeFolderClick(object sender, RoutedEventArgs e)
        {
            using (var dialog = new System.Windows.Forms.FolderBrowserDialog { Description = "Choose where to install AuraCrypt", SelectedPath = this.FolderText.Text })
            {
                if (dialog.ShowDialog() != System.Windows.Forms.DialogResult.OK) return;
                var folder = dialog.SelectedPath;
                this.FolderText.Text = string.Equals(System.IO.Path.GetFileName(folder), "AuraCrypt", StringComparison.OrdinalIgnoreCase) ? folder : System.IO.Path.Combine(folder, "AuraCrypt");
            }
        }

        private void OnContinueClick(object sender, RoutedEventArgs e)
        {
            if (this.AppIsRunning(this.MaintenanceNotice)) return;
            this.Begin(this.UninstallChoice.IsChecked == true ? LaunchAction.Uninstall : LaunchAction.Repair);
        }

        private void OnRetryClick(object sender, RoutedEventArgs e)
        {
            this.busy = true;
            this.CancelButton.IsEnabled = true;
            this.CancelButton.Content = "Cancel";
            this.SetProgress(0);
            this.Show(this.ProgressScreen);
            this.setup.Retry();
        }

        private void OnCopyDetailsClick(object sender, RoutedEventArgs e)
        {
            try { Clipboard.SetText(this.errorDetails); } catch (Exception) { /* clipboard busy: nothing to lose */ }
        }

        private void OnLicenseClick(object sender, RoutedEventArgs e)
        {
            var license = System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "License.txt");
            if (File.Exists(license)) Process.Start(new ProcessStartInfo(license) { UseShellExecute = true });
        }

        private void OnWinFspNavigate(object sender, RequestNavigateEventArgs e)
        {
            try { Process.Start(new ProcessStartInfo(e.Uri.AbsoluteUri) { UseShellExecute = true }); }
            catch (Exception) { /* no browser: the address stays visible in the rail */ }
            e.Handled = true;
        }

        private void OnFinishClick(object sender, RoutedEventArgs e)
        {
            if (this.OpenNowCheck.Visibility == Visibility.Visible && this.OpenNowCheck.IsChecked == true)
            {
                this.setup.OpenApp();
            }
            this.setup.Exit(this.exitCode);
        }

        /// <summary>Renders each screen with sample states to PNG files for design review. Changes nothing on the PC.</summary>
        internal void RenderPreviews(string folder)
        {
            Directory.CreateDirectory(folder);
            void Save(string name)
            {
                this.UpdateLayout();
                var bitmap = new RenderTargetBitmap((int)this.Root.ActualWidth, (int)this.Root.ActualHeight, 96, 96, PixelFormats.Pbgra32);
                bitmap.Render(this.Root);
                var encoder = new PngBitmapEncoder();
                encoder.Frames.Add(BitmapFrame.Create(bitmap));
                using (var file = File.Create(System.IO.Path.Combine(folder, name + ".png"))) encoder.Save(file);
            }
            this.ShowStart(false, false, LaunchAction.Install); Save("1-welcome");
            this.SetSteps(2); this.Show(this.OptionsScreen); Save("2-options");
            this.Tasks.Children.Clear();
            this.AddTask(SetupApplication.WinFspPackage, "WinFsp drive driver", "active", null);
            this.AddTask(SetupApplication.AppPackage, "AuraCrypt app and shortcuts", "pending", null);
            this.ProgressCaption.Text = "Installing the WinFsp drive driver"; this.SetProgress(62);
            this.SetSteps(3); this.Show(this.ProgressScreen); Save("3-installing");
            this.ShowResult(LaunchAction.Install, 0, false); Save("4-done");
            this.ShowResult(LaunchAction.Install, unchecked((int)0x80070652), false); Save("5-error");
            this.ShowStart(true, true, LaunchAction.Install); Save("6-maintenance");
        }
    }
}
