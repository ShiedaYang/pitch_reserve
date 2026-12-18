using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Pitch Reserve")]
[assembly: AssemblyProduct("Pitch Reserve")]
[assembly: AssemblyVersion("0.1.1.0")]

internal static class Launcher {
    const string Title = "Pitch Reserve";
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string App = Path.Combine(Root, "app");
    static volatile bool ready;
    static bool background;

    [STAThread]
    static int Main(string[] args) {
        Application.EnableVisualStyles();
        background = Array.IndexOf(args, "--background") >= 0;
        bool paused = Array.IndexOf(args, "--paused") >= 0;
        bool stop = Array.IndexOf(args, "--stop") >= 0;
        foreach (var arg in args)
            if (arg != "--stop" && arg != "--paused" && arg != "--background") return 2;
        try {
            var data = Environment.GetEnvironmentVariable("PITCH_DATA_DIR");
            if (String.IsNullOrEmpty(data))
                data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PitchReserve");
            data = Path.GetFullPath(data).TrimEnd('\\');
            if (data.StartsWith(@"\\") || data.StartsWith(Root, StringComparison.OrdinalIgnoreCase))
                return Fail("请把数据目录放在程序目录以外的本地磁盘。");
            string prefix = @"Local\PitchReserve-" + Hash(Encoding.UTF8.GetBytes(data.ToUpperInvariant()));
            bool owner;
            using (var mutex = new Mutex(true, prefix, out owner))
            using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, prefix + "-Open"))
            using (var exit = new EventWaitHandle(false, EventResetMode.AutoReset, prefix + "-Exit")) {
                if (!owner) {
                    if (stop) exit.Set();
                    else if (!background) show.Set();
                    return 0;
                }
                if (stop) return 0;
                using (var progress = new NotifyIcon())
                using (var menu = new ContextMenuStrip()) {
                    menu.Items.Add("取消启动", null, (s,e) => exit.Set());
                    progress.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                    progress.ContextMenuStrip = menu;
                    progress.Text = Title + " · 正在校验程序";
                    progress.Visible = true;
                    var check = System.Threading.Tasks.Task.Run(() => Verify());
                    while (!check.IsCompleted) {
                        Application.DoEvents();
                        if (exit.WaitOne(100)) return 0;
                    }
                    if (exit.WaitOne(0)) return 0;
                    if (!check.Result) return Fail("程序文件校验失败。请重新下载并完整解压官方 ZIP 到空目录。");
                }
                Directory.CreateDirectory(data);
                using (var instance = new FileStream(Path.Combine(data,"launcher.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite,FileShare.None))
                    return Run(data, paused, show, exit);
            }
        } catch (Exception) {
            return Fail("启动器无法运行。请检查文件是否完整、数据目录是否可写，以及是否已在其他会话启动。");
        }
    }

    static string Hex(byte[] bytes) { return BitConverter.ToString(bytes).Replace("-", ""); }
    static string Hash(byte[] bytes) {
        using (var hash = SHA256.Create()) return Hex(hash.ComputeHash(bytes));
    }
    static bool Verify() {
        if (!Directory.Exists(App)) return false;
        var expected = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        using (var input = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("manifest"))) {
            string line;
            while ((line = input.ReadLine()) != null)
                expected.Add(line.Substring(65), line.Substring(0,64));
        }
        var pending = new Stack<string>(); pending.Push(App);
        using (var hash = SHA256.Create()) {
            while (pending.Count != 0) {
                string current = pending.Pop();
                var attr = File.GetAttributes(current);
                if ((attr & FileAttributes.ReparsePoint) != 0) return false;
                if ((attr & FileAttributes.Directory) != 0) {
                    foreach (var file in Directory.EnumerateFileSystemEntries(current)) pending.Push(file);
                    continue;
                }
                string path = current.Substring(App.Length + 1), digest;
                if (!expected.TryGetValue(path,out digest)) return false;
                using (var stream = File.OpenRead(current))
                    if (Hex(hash.ComputeHash(stream)) != digest) return false;
                expected.Remove(path);
            }
        }
        return expected.Count == 0;
    }

    static int Run(string data, bool paused, EventWaitHandle show, EventWaitHandle exit) {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        string url = "http://127.0.0.1:" + port + "/";
        var start = new ProcessStartInfo(Path.Combine(App, "node.exe"),
            "--disable-warning=ExperimentalWarning scripts/windows-server.ts") {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = App,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        // Never inherit a server's LAN binding, proxy, profiler or Node preload settings.
        var env = start.EnvironmentVariables;
        env.Clear();
        foreach (string name in new[]{"SystemRoot","windir","SystemDrive","TEMP","TMP","USERPROFILE","APPDATA",
                                      "LOCALAPPDATA","ProgramFiles","ProgramFiles(x86)","ProgramW6432","ProgramData",
                                      "USERNAME","USERDOMAIN","COMPUTERNAME","PATHEXT","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE"})
            if (Environment.GetEnvironmentVariable(name) != null) env[name] = Environment.GetEnvironmentVariable(name);
        string system = Environment.SystemDirectory;
        env["PATH"] = system + ";" + Path.Combine(system,@"WindowsPowerShell\v1.0");
        env["COMSPEC"] = Path.Combine(system, "cmd.exe");
        env["PITCH_DATA_DIR"] = data;
        env["PORT"] = port.ToString();
        env["PITCH_HOST"] = "127.0.0.1";
        if (paused) env["PITCH_START_PAUSED"] = "1";
        using (var process = new Process { StartInfo = start })
        using (var tray = new NotifyIcon())
        using (var menu = new ContextMenuStrip())
        using (var timer = new System.Windows.Forms.Timer { Interval = 250 }) {
            bool opening = !background, stopping = false, started = false;
            var open = menu.Items.Add("打开控制台", null, (s,e) => opening = true);
            open.Enabled = false;
            menu.Items.Add("打开日志目录", null, (s,e) => {
                try { var folder=Directory.CreateDirectory(Path.Combine(data,"logs")); Process.Start(folder.FullName); }
                catch { Fail("无法打开日志目录。"); }
            });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("停止服务并退出", null, (s,e) => exit.Set());
            tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            tray.ContextMenuStrip = menu;
            tray.Text = Title + " · 正在启动";
            tray.DoubleClick += (s,e) => opening = true;
            process.OutputDataReceived += (s,e) => { if (e.Data == "PITCH_READY") ready = true; };
            process.ErrorDataReceived += (s,e) => { }; // No raw provider output in desktop logs.
            process.Start();
            process.BeginOutputReadLine(); process.BeginErrorReadLine();
            tray.Visible = true;
            timer.Tick += (s,e) => {
                if (process.HasExited) { timer.Stop(); Application.ExitThread(); return; }
                if (stopping) return;
                if (exit.WaitOne(0)) {
                    stopping = true;
                    tray.Text = Title + " · 正在保存会话";
                    open.Enabled = false;
                    try { process.StandardInput.Close(); } catch (IOException) { }
                    return;
                }
                if (show.WaitOne(0)) opening = true;
                if (!ready) return;
                if (!started) {
                    started = true; open.Enabled = true;
                    tray.Text = Title + " · 本机控制台";
                }
                if (opening) {
                    opening = false;
                    try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
                    catch { MessageBox.Show("请在浏览器打开 " + url,Title); }
                }
            };
            timer.Start();
            Application.Run();
            tray.Visible = false;
            if (process.ExitCode != 0)
                return Fail("服务未能正常运行。请检查 Microsoft Edge 和数据目录中的 logs 文件夹。");
            return 0;
        }
    }
    static int Fail(string message) {
        if (!background) MessageBox.Show(message,Title,MessageBoxButtons.OK,MessageBoxIcon.Error);
        return 1;
    }
}
