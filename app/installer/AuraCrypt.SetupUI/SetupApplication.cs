namespace AuraCrypt.Setup
{
    using System;
    using System.Linq;
    using System.Windows;
    using System.Windows.Interop;
    using System.Windows.Threading;
    using WixToolset.BootstrapperApplicationApi;

    /// <summary>Bridges Burn's engine events to the setup window. Engine callbacks arrive on a worker thread.</summary>
    public sealed class SetupApplication : BootstrapperApplication
    {
        public const string WinFspPackage = "WinFsp";
        public const string AppPackage = "AuraCryptApp";
        /// <summary>ERROR_SHARING_VIOLATION: AuraCrypt or its engine is running and may have a vault open.</summary>
        public const int AppRunningStatus = unchecked((int)0x80070020);

        private Dispatcher dispatcher;
        private MainWindow window;
        private IntPtr windowHandle;
        private int result;
        private int cacheProgress;
        private int executeProgress;
        private volatile bool cancelRequested;
        private LaunchAction? retryAction;

        internal static bool Succeeded(int status) => status >= 0; // HRESULT convention

        /// <summary>Must match the WinFsp InstallCondition in Bundle.wxs.</summary>
        internal const string WinFspNeeded = "NOT WinFspInstallDir OR WinFspVersion < v2.0";

        internal IEngine Engine => this.engine;
        internal IBootstrapperCommand Command { get; private set; }
        internal LaunchAction PlannedAction { get; private set; }

        protected override void OnCreate(CreateEventArgs args)
        {
            base.OnCreate(args);
            this.Command = args.Command;
        }

        protected override void Run()
        {
            this.dispatcher = Dispatcher.CurrentDispatcher;
            // An Application object registers pack:// URIs, which the bundled fonts are loaded through.
            if (Application.Current == null) new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };

            var arguments = this.Command.ParseCommandLine().UnknownCommandLineArgs;
            var preview = arguments.FirstOrDefault(arg => arg.StartsWith("-previewscreens=", StringComparison.OrdinalIgnoreCase));
            // Started by AuraCrypt's own updater: it is closing now and must be open again afterwards, updated or not.
            bool update = arguments.Contains("-update", StringComparer.OrdinalIgnoreCase);
            bool showUi = this.Command.Display == Display.Full || this.Command.Display == Display.Passive;
            if (showUi || preview != null)
            {
                this.window = new MainWindow(this);
                this.windowHandle = new WindowInteropHelper(this.window).EnsureHandle();
                this.window.Show();
            }
            else
            {
                // Burn refuses Apply without a parent window, even silently (/quiet, or an old version removing itself
                // during an upgrade). A hidden handle satisfies it; without one setup waited forever.
                this.windowHandle = new WindowInteropHelper(new Window()).EnsureHandle();
            }

            if (preview != null)
            {
                // Design check only: renders every screen to PNG and exits without detecting or changing anything.
                this.window.RenderPreviews(preview.Substring("-previewscreens=".Length).Trim('"'));
                this.Engine.Quit(0);
                return;
            }

            if (update)
            {
                var deadline = DateTime.UtcNow.AddSeconds(30); // after this the running check in Start stops setup
                while (AppIsRunning() && DateTime.UtcNow < deadline) System.Threading.Thread.Sleep(250);
            }

            this.Safely(() => this.Engine.Detect());
            Dispatcher.Run();
            if (update) this.OpenApp();

            int exitCode = this.result;
            if ((exitCode & 0xFFFF0000) == unchecked((int)0x80070000)) exitCode &= 0xFFFF; // plain Win32 code for scripts
            this.Engine.Quit(exitCode);
        }

        /// <summary>Through Explorer, so AuraCrypt never inherits admin rights if setup itself was started elevated.</summary>
        internal void OpenApp()
        {
            var app = System.IO.Path.Combine(this.Format("[InstallFolder]"), "AuraCrypt.exe");
            if (System.IO.File.Exists(app)) System.Diagnostics.Process.Start("explorer.exe", "\"" + app + "\"");
        }

        internal void Exit(int code)
        {
            this.result = code;
            this.dispatcher.InvokeShutdown();
        }

        internal string Variable(string name) => this.Engine.ContainsVariable(name) ? this.Engine.GetVariableString(name) : "";

        internal string Format(string value) => this.Engine.FormatString(value);

        /// <summary>Replacing or removing files under a running engine could lose unsaved vault changes.</summary>
        internal static bool AppIsRunning() =>
            System.Diagnostics.Process.GetProcessesByName("AuraCrypt").Length > 0 || System.Diagnostics.Process.GetProcessesByName("USB_Encryptor").Length > 0;

        internal void Start(LaunchAction action)
        {
            this.PlannedAction = action;
            // Every path (first try, Try again, /quiet, /passive) passes here, so the running check cannot be skipped.
            if (AppIsRunning()) { this.Finish(AppRunningStatus, false); return; }
            this.cancelRequested = false;
            this.cacheProgress = this.executeProgress = 0;
            this.Safely(() => this.Engine.Plan(action));
        }

        /// <summary>An engine call that throws must end setup with its error, never leave it waiting for an event that will not come.</summary>
        private void Safely(Action engineCall)
        {
            try { engineCall(); }
            catch (Exception e)
            {
                try { this.Engine.Log(LogLevel.Error, "AuraCrypt setup: " + e.Message); } catch (Exception) { /* logging must not mask the failure */ }
                this.Finish(e.HResult < 0 ? e.HResult : unchecked((int)0x80004005), false);
            }
        }

        /// <summary>After a failed attempt Burn needs a fresh Detect before it can plan again.</summary>
        internal void Retry()
        {
            // A failed Detect planned nothing: detect again and show the start screen instead of re-planning Unknown.
            this.retryAction = this.PlannedAction == LaunchAction.Unknown ? (LaunchAction?)null : this.PlannedAction;
            this.Safely(() => this.Engine.Detect());
        }

        internal void RequestCancel() => this.cancelRequested = true;

        /// <summary>An upgrade is a new bundle, so its own defaults would move a custom install and bring back removed shortcuts.</summary>
        private void ApplyPreviousChoices()
        {
            var folder = this.Variable("PreviousInstallFolder");
            if (folder.Length == 0) return;
            this.Engine.SetVariableString("InstallFolder", folder.TrimEnd('\\'), false);
            this.Engine.SetVariableNumeric("DesktopShortcut", this.Variable("PreviousDesktopShortcut") == "1" ? 1 : 0);
            this.Engine.SetVariableNumeric("StartMenuShortcut", this.Variable("PreviousStartMenuShortcut") == "1" ? 1 : 0);
        }

        private void OnUi(Action action)
        {
            if (this.window != null) this.dispatcher.BeginInvoke(action);
        }

        protected override void OnDetectComplete(DetectCompleteEventArgs args)
        {
            if (!Succeeded(args.Status))
            {
                if (this.window == null) this.Exit(args.Status);
                else this.OnUi(() => this.window.ShowResult(LaunchAction.Install, args.Status, false));
                return;
            }

            if (this.retryAction.HasValue)
            {
                var action = this.retryAction.Value;
                this.retryAction = null;
                this.Start(action);
                return;
            }

            this.ApplyPreviousChoices();
            bool winFspPresent = this.Variable("WinFspInstallDir").Length > 0 && !this.Engine.EvaluateCondition(WinFspNeeded);
            if (this.window == null)
            {
                this.Start(this.Command.Action); // /quiet: no window at all
                return;
            }
            if (this.Command.Display == Display.Passive)
            {
                this.OnUi(() => this.window.BeginAutomatic(this.Command.Action, winFspPresent)); // /passive: progress only, no clicks
                return;
            }

            bool installed = this.Engine.ContainsVariable("WixBundleInstalled") && this.Engine.GetVariableNumeric("WixBundleInstalled") == 1;
            this.OnUi(() => this.window.ShowStart(installed, winFspPresent, this.Command.Action));
        }

        protected override void OnPlanComplete(PlanCompleteEventArgs args)
        {
            if (Succeeded(args.Status)) this.Safely(() => this.Engine.Apply(this.windowHandle));
            else this.Finish(args.Status, false);
        }

        protected override void OnExecutePackageBegin(ExecutePackageBeginEventArgs args)
        {
            this.OnUi(() => this.window.PackageStarted(args.PackageId));
            args.Cancel = this.cancelRequested;
        }

        protected override void OnExecutePackageComplete(ExecutePackageCompleteEventArgs args)
        {
            this.OnUi(() => this.window.PackageFinished(args.PackageId, Succeeded(args.Status)));
        }

        protected override void OnCacheAcquireProgress(CacheAcquireProgressEventArgs args)
        {
            this.cacheProgress = args.OverallPercentage;
            this.ReportProgress();
            args.Cancel = this.cancelRequested;
        }

        protected override void OnExecuteProgress(ExecuteProgressEventArgs args)
        {
            this.executeProgress = args.OverallPercentage;
            this.ReportProgress();
            args.Cancel = this.cancelRequested;
        }

        protected override void OnProgress(ProgressEventArgs args)
        {
            args.Cancel = this.cancelRequested;
        }

        protected override void OnApplyComplete(ApplyCompleteEventArgs args)
        {
            this.Finish(args.Status, args.Restart == ApplyRestart.RestartRequired);
        }

        private void ReportProgress()
        {
            // Burn reports caching and execution separately; showing their average keeps one bar moving forward.
            int overall = (this.cacheProgress + this.executeProgress) / 2;
            this.OnUi(() => this.window.SetProgress(overall));
        }

        private void Finish(int status, bool restartRequired)
        {
            this.result = status;
            if (this.window == null || this.Command.Display == Display.Passive) this.Exit(status);
            else this.OnUi(() => this.window.ShowResult(this.PlannedAction, status, restartRequired));
        }
    }
}
