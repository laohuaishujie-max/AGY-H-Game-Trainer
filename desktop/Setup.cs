using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Threading;
using System.Windows.Forms;
using System.Reflection;

class Setup {
    static void StopInstalledProcesses(string baseDir) {
        string prefix = baseDir.TrimEnd('\\') + "\\";
        foreach (string procName in new[] { "AGYBox", "AGYNumbers", "node" }) {
            foreach (var p in Process.GetProcessesByName(procName)) {
                try {
                    string exePath = p.MainModule != null ? p.MainModule.FileName : null;
                    if (!string.IsNullOrEmpty(exePath) && exePath.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                } catch { }
            }
        }
        Thread.Sleep(250);
    }

    static int CleanOldVersions(string baseDir, string keepDir) {
        int removed = 0;
        if (!Directory.Exists(baseDir)) return 0;
        string keepFull = Path.GetFullPath(keepDir).TrimEnd('\\');
        foreach (string dir in Directory.GetDirectories(baseDir)) {
            string full = Path.GetFullPath(dir).TrimEnd('\\');
            if (string.Equals(full, keepFull, StringComparison.OrdinalIgnoreCase)) continue;
            try {
                Directory.Delete(full, true);
                removed++;
            } catch { }
        }
        return removed;
    }

    [STAThread] static void Main() {
        string baseDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AGYBox");
        string target = Path.Combine(baseDir, "3.1");
        if (MessageBox.Show(
            "安装绅士魔盒 3.1 并创建桌面快捷方式？\n\n" +
            "安装位置：" + target + "\n" +
            "安装时会自动关闭并卸载旧版本，保留你的游戏库和设置。\n" +
            "需要 Microsoft Edge WebView2 运行时。",
            "绅士魔盒",
            MessageBoxButtons.OKCancel) != DialogResult.OK) return;
        try {
            Directory.CreateDirectory(baseDir);
            StopInstalledProcesses(baseDir);

            string temp = target + "-" + Guid.NewGuid().ToString("N");
            using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
            using (var zip = new ZipArchive(source)) zip.ExtractToDirectory(temp);
            if (Directory.Exists(target)) Directory.Delete(target, true);
            Directory.Move(temp, target);

            int cleaned = CleanOldVersions(baseDir, target);

            string exe = Path.Combine(target, "AGYBox.exe");
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link = shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "绅士魔盒.lnk"));
            link.TargetPath = exe;
            link.WorkingDirectory = target;
            link.IconLocation = exe + ",0";
            link.Save();

            string msg = cleaned > 0
                ? "已安装 3.1，并自动卸载清理了 " + cleaned + " 个旧版本（游戏库与设置已保留）。\n现在打开绅士魔盒吗？"
                : "已安装 3.1。现在打开绅士魔盒吗？";
            if (MessageBox.Show(msg, "绅士魔盒", MessageBoxButtons.YesNo) == DialogResult.Yes) Process.Start(exe);
        } catch (Exception ex) {
            MessageBox.Show(ex.Message, "安装失败");
        }
    }
}
