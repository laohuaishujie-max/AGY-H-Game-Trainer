using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

class Launcher {
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static Process RunNode(string script) {
        var start = new ProcessStartInfo(Path.Combine(Root, "node.exe"), script);
        start.WorkingDirectory = Root;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.EnvironmentVariables["AGY_NO_BROWSER"] = "1";
        return Process.Start(start);
    }

    static bool Ready(string url) {
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.Proxy = null;
        req.Timeout = 600;
        req.AllowAutoRedirect = false;
        try {
            using (var response = req.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream()))
                return reader.ReadToEnd().Contains("<title>AGY RPG 修改器 · 社区版</title>");
        } catch (WebException) { return false; }
    }

    [STAThread]
    static int Main() {
        int port;
        if (!int.TryParse(Environment.GetEnvironmentVariable("AGY_PORT"), out port) || port < 1 || port > 65535) port = 18473;
        var url = "http://127.0.0.1:" + port + "/";
        try {
            if (!Ready(url)) {
                using (var server = RunNode("server.js")) {
                    var timer = Stopwatch.StartNew();
                    while (!Ready(url)) {
                        if (server.HasExited || timer.ElapsedMilliseconds > 15000)
                            throw new Exception("本地服务未能启动。请检查端口 " + port + "  是否已被旧版修改器或其他程序占用。");
                        Thread.Sleep(150);
                    }
                }
            }
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
            catch { throw new Exception("修改器已启动，请在浏览器地址栏输入 " + url); }
            return 0;
        } catch (Exception error) {
            MessageBox.Show(error.Message, "AGY RPG 修改器", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
    }
}
