using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class Launcher
{
    private static Mutex singleInstance;
    private static EventWaitHandle exitEvent;
    private static Process server;
    private static NotifyIcon tray;
    private static bool watchBrowser;
    private static bool windowSeen;
    private static DateTime watchStart;
    private static readonly Queue<string> outputTail = new Queue<string>();
    private static readonly int Port = GetPort();
    private static readonly string Url = "http://localhost:" + Port;
    private const string AppName = "Oh My RTSP";
    private const string WindowTitle = "Oh My RTSP";
    private const string ExitEventName = @"Local\OhMyRTSP_Exit_9B42D1";
    private const string MutexName = @"Local\OhMyRTSP_Native_9B42D1";

    private static int GetPort()
    {
        string env = Environment.GetEnvironmentVariable("OHMYRTSP_PORT");
        int p;
        if (!string.IsNullOrEmpty(env) && int.TryParse(env, out p) && p > 0 && p < 65536) return p;
        env = Environment.GetEnvironmentVariable("PORT");
        if (!string.IsNullOrEmpty(env) && int.TryParse(env, out p) && p > 0 && p < 65536) return p;
        return 3100;
    }

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--shutdown")
        {
            try
            {
                using (EventWaitHandle handle = EventWaitHandle.OpenExisting(ExitEventName))
                {
                    handle.Set();
                }
            }
            catch
            {
            }
            return;
        }

        bool createdNew;
        singleInstance = new Mutex(true, MutexName, out createdNew);
        if (!createdNew)
        {
            MessageBox.Show(AppName + " is already running.", AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
        string root = Directory.Exists(Path.Combine(exeDir, "dist"))
            ? exeDir
            : Directory.GetParent(exeDir).FullName;
        string script = Path.Combine(exeDir, "server.cjs");

        if (!File.Exists(script) || !Directory.Exists(Path.Combine(root, "dist")))
        {
            MessageBox.Show("Server bundle or dist folder is missing.", AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        try
        {
            StartServer(script, root);
            if (!WaitForHealth())
            {
                StopServer();
                MessageBox.Show("Server failed to start.\n\n" + string.Join("\n", outputTail.ToArray()), AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            WatchBrowser();
            Application.EnableVisualStyles();
            SetupTray();
            SetupExitWatcher();
            using (Form host = new Form())
            {
                host.ShowInTaskbar = false;
                host.WindowState = FormWindowState.Minimized;
                host.Load += delegate(object sender, EventArgs e) { host.Hide(); };
                Application.Run(host);
            }
        }
        finally
        {
            if (tray != null)
            {
                tray.Visible = false;
                tray.Dispose();
            }
            StopServer();
            if (exitEvent != null)
            {
                exitEvent.Close();
            }
            singleInstance.ReleaseMutex();
        }
    }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder text, int maxCount);

    private static bool AppWindowExists()
    {
        bool found = false;
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            if (IsWindowVisible(hWnd))
            {
                StringBuilder title = new StringBuilder(256);
                GetWindowText(hWnd, title, title.Capacity);
                StringBuilder cls = new StringBuilder(128);
                GetClassName(hWnd, cls, cls.Capacity);
                if (title.ToString().IndexOf(WindowTitle, StringComparison.OrdinalIgnoreCase) >= 0 &&
                    cls.ToString().StartsWith("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase))
                {
                    found = true;
                    return false;
                }
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    private static void WatchBrowser()
    {
        windowSeen = false;
        watchStart = DateTime.Now;
        watchBrowser = true;
        OpenBrowser();
    }

    private static void SetupExitWatcher()
    {
        exitEvent = new EventWaitHandle(false, EventResetMode.ManualReset, ExitEventName);
        System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        timer.Interval = 300;
        timer.Tick += delegate(object sender, EventArgs e)
        {
            if (exitEvent.WaitOne(0))
            {
                timer.Stop();
                Application.Exit();
                return;
            }
            if (watchBrowser)
            {
                if (AppWindowExists())
                {
                    windowSeen = true;
                }
                else if (windowSeen)
                {
                    timer.Stop();
                    Application.Exit();
                }
                else if ((DateTime.Now - watchStart).TotalSeconds > 20)
                {
                    watchBrowser = false;
                }
            }
        };
        timer.Start();
    }

    private static void StartServer(string script, string root)
    {
        server = new Process();
        server.StartInfo.FileName = "node.exe";
        server.StartInfo.Arguments = "\"" + script + "\"";
        server.StartInfo.WorkingDirectory = root;
        server.StartInfo.UseShellExecute = false;
        server.StartInfo.CreateNoWindow = true;
        server.StartInfo.RedirectStandardOutput = true;
        server.StartInfo.RedirectStandardError = true;
        server.StartInfo.EnvironmentVariables["PORT"] = Port.ToString();
        server.OutputDataReceived += OnOutput;
        server.ErrorDataReceived += OnOutput;
        server.Start();
        server.BeginOutputReadLine();
        server.BeginErrorReadLine();
    }

    private static void OnOutput(object sender, DataReceivedEventArgs e)
    {
        if (string.IsNullOrEmpty(e.Data))
        {
            return;
        }
        lock (outputTail)
        {
            outputTail.Enqueue(e.Data);
            while (outputTail.Count > 20)
            {
                outputTail.Dequeue();
            }
        }
    }

    private static bool WaitForHealth()
    {
        using (HttpClient client = new HttpClient())
        {
            client.Timeout = TimeSpan.FromSeconds(1);
            for (int i = 0; i < 60; i++)
            {
                if (server.HasExited)
                {
                    return false;
                }
                try
                {
                    HttpResponseMessage response = client.GetAsync("http://127.0.0.1:" + Port + "/api/health").Result;
                    if ((int)response.StatusCode == 200)
                    {
                        return true;
                    }
                }
                catch
                {
                }
                Thread.Sleep(250);
            }
        }
        return false;
    }

    private static void OpenBrowser()
    {
        string edge = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe");
        if (!File.Exists(edge))
        {
            edge = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe");
        }
        string chrome = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe");

        string browser = File.Exists(edge) ? edge : (File.Exists(chrome) ? chrome : null);
        if (browser == null)
        {
            Process.Start(Url);
            return;
        }

        ProcessStartInfo start = new ProcessStartInfo(browser);
        start.Arguments = "--app=" + Url + " --window-size=1440,900";
        start.UseShellExecute = false;
        Process.Start(start);
    }

    private static void SetupTray()
    {
        tray = new NotifyIcon();
        using (Stream iconStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("OhMyRTSP.LauncherIcon"))
        {
            tray.Icon = iconStream != null ? new Icon(iconStream) : SystemIcons.Application;
        }
        tray.Text = AppName;
        tray.Visible = true;

        ContextMenu menu = new ContextMenu();
        menu.MenuItems.Add("Open " + AppName, delegate(object sender, EventArgs e) { WatchBrowser(); });
        menu.MenuItems.Add("Exit", delegate(object sender, EventArgs e) { Application.Exit(); });
        tray.ContextMenu = menu;
        tray.DoubleClick += delegate(object sender, EventArgs e) { WatchBrowser(); };
    }

    private static void StopServer()
    {
        if (server == null)
        {
            return;
        }
        try
        {
            if (!server.HasExited)
            {
                server.Kill();
                server.WaitForExit(3000);
            }
        }
        catch
        {
        }
    }
}

