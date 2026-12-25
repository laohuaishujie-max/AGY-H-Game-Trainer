using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;
using System.Reflection;
using Microsoft.Win32;

class Setup {
    const string RegKeyPath = @"Software\AGYBox";
    const string RegValueName = "InstallDir";
    const string AppVersion = "3.3";

    static string GetSavedInstallDir() {
        try {
            using (var key = Registry.CurrentUser.OpenSubKey(RegKeyPath)) {
                var val = key != null ? key.GetValue(RegValueName) as string : null;
                if (!string.IsNullOrWhiteSpace(val)) return val.Trim();
            }
        } catch { }
        return "";
    }

    static void SaveInstallDir(string dir) {
        try {
            using (var key = Registry.CurrentUser.CreateSubKey(RegKeyPath)) {
                if (key != null) key.SetValue(RegValueName, dir);
            }
        } catch { }
    }

    static string DefaultBaseDir() {
        string saved = GetSavedInstallDir();
        if (!string.IsNullOrWhiteSpace(saved)) return saved;
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AGYBox");
    }

    static void StopInstalledProcesses(string baseDir) {
        if (string.IsNullOrWhiteSpace(baseDir)) return;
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
        if (string.IsNullOrWhiteSpace(baseDir) || !Directory.Exists(baseDir)) return 0;
        string keepFull = string.IsNullOrEmpty(keepDir) ? "" : Path.GetFullPath(keepDir).TrimEnd('\\');
        foreach (string dir in Directory.GetDirectories(baseDir)) {
            string full = Path.GetFullPath(dir).TrimEnd('\\');
            if (!string.IsNullOrEmpty(keepFull) && string.Equals(full, keepFull, StringComparison.OrdinalIgnoreCase)) continue;
            // Only remove version folders created by Setup (e.g. 2.5, 3.0, 3.1, 3.2) so user folders stay safe
            string name = Path.GetFileName(full);
            if (!System.Text.RegularExpressions.Regex.IsMatch(name, @"^\d+\.\d+(\.\d+)?$")) continue;
            try {
                Directory.Delete(full, true);
                removed++;
            } catch { }
        }
        return removed;
    }

    static bool ShowInstallDialog(out string chosenBaseDir, out bool createShortcut) {
        string initial = DefaultBaseDir();
        bool accepted = false;
        string selectedDir = initial;
        bool wantShortcut = true;

        using (var form = new Form()) {
            form.Text = "绅士魔盒 · AGY Box " + AppVersion + " 安装向导";
            form.FormBorderStyle = FormBorderStyle.FixedDialog;
            form.MaximizeBox = false;
            form.MinimizeBox = false;
            form.StartPosition = FormStartPosition.CenterScreen;
            form.ClientSize = new Size(520, 232);
            form.Font = new Font("Microsoft YaHei", 9.5f);
            form.BackColor = Color.FromArgb(249, 248, 241);
            form.ForeColor = Color.FromArgb(23, 68, 60);
            try { form.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var title = new Label {
                Text = "安装 绅士魔盒 · AGY Box " + AppVersion,
                Font = new Font("Microsoft YaHei", 13f, FontStyle.Bold),
                AutoSize = true,
                Location = new Point(22, 18)
            };
            var desc = new Label {
                Text = "安装时会自动关闭并卸载旧版本，完整保留你的游戏库和设置（需 Edge WebView2）。",
                AutoSize = true,
                MaximumSize = new Size(476, 0),
                ForeColor = Color.FromArgb(74, 102, 95),
                Location = new Point(22, 52)
            };
            var pathLabel = new Label {
                Text = "安装目录（可自定义到 D 盘或其他盘）：",
                AutoSize = true,
                Location = new Point(22, 86)
            };
            var pathBox = new TextBox {
                Text = initial,
                Location = new Point(22, 112),
                Size = new Size(376, 28)
            };
            var browseBtn = new Button {
                Text = "浏览…",
                Location = new Point(406, 110),
                Size = new Size(90, 30),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.White
            };
            var shortcutCheck = new CheckBox {
                Text = "创建桌面快捷方式（绅士魔盒）",
                Checked = true,
                AutoSize = true,
                Location = new Point(22, 152)
            };
            var installBtn = new Button {
                Text = "立即安装",
                Location = new Point(296, 182),
                Size = new Size(100, 34),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(32, 80, 70),
                ForeColor = Color.White
            };
            var cancelBtn = new Button {
                Text = "取消",
                Location = new Point(406, 182),
                Size = new Size(90, 34),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.White
            };

            browseBtn.Click += delegate {
                using (var dlg = new FolderBrowserDialog()) {
                    dlg.Description = "选择绅士魔盒安装目录（建议选择如 D:\\AGYBox）";
                    if (Directory.Exists(pathBox.Text)) dlg.SelectedPath = pathBox.Text;
                    if (dlg.ShowDialog(form) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath)) {
                        string picked = dlg.SelectedPath.Trim();
                        string leaf = Path.GetFileName(picked.TrimEnd('\\'));
                        if (string.IsNullOrEmpty(leaf) || !string.Equals(leaf, "AGYBox", StringComparison.OrdinalIgnoreCase)) {
                            picked = Path.Combine(picked, "AGYBox");
                        }
                        pathBox.Text = picked;
                    }
                }
            };
            installBtn.Click += delegate {
                string raw = (pathBox.Text ?? "").Trim();
                if (string.IsNullOrWhiteSpace(raw) || !Path.IsPathRooted(raw)) {
                    MessageBox.Show(form, "请输入或选择有效的完整路径（例如 D:\\AGYBox）。", "提示");
                    return;
                }
                selectedDir = Path.GetFullPath(raw).TrimEnd('\\');
                wantShortcut = shortcutCheck.Checked;
                accepted = true;
                form.Close();
            };
            cancelBtn.Click += delegate { form.Close(); };

            form.Controls.AddRange(new Control[] { title, desc, pathLabel, pathBox, browseBtn, shortcutCheck, installBtn, cancelBtn });
            form.AcceptButton = installBtn;
            form.CancelButton = cancelBtn;
            Application.Run(form);
        }

        chosenBaseDir = selectedDir;
        createShortcut = wantShortcut;
        return accepted;
    }

    [STAThread] static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        string baseDir;
        bool createShortcut;
        if (!ShowInstallDialog(out baseDir, out createShortcut)) return;

        string defaultOldDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AGYBox");
        string savedOldDir = GetSavedInstallDir();
        string target = Path.Combine(baseDir, AppVersion);

        try {
            Directory.CreateDirectory(baseDir);
            StopInstalledProcesses(baseDir);
            if (!string.Equals(defaultOldDir, baseDir, StringComparison.OrdinalIgnoreCase)) StopInstalledProcesses(defaultOldDir);
            if (!string.IsNullOrEmpty(savedOldDir) && !string.Equals(savedOldDir, baseDir, StringComparison.OrdinalIgnoreCase)) StopInstalledProcesses(savedOldDir);

            string temp = target + "-" + Guid.NewGuid().ToString("N");
            using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
            using (var zip = new ZipArchive(source)) zip.ExtractToDirectory(temp);
            if (Directory.Exists(target)) Directory.Delete(target, true);
            Directory.Move(temp, target);

            int cleaned = CleanOldVersions(baseDir, target);
            if (!string.Equals(defaultOldDir, baseDir, StringComparison.OrdinalIgnoreCase)) cleaned += CleanOldVersions(defaultOldDir, target);
            if (!string.IsNullOrEmpty(savedOldDir) && !string.Equals(savedOldDir, baseDir, StringComparison.OrdinalIgnoreCase) && !string.Equals(savedOldDir, defaultOldDir, StringComparison.OrdinalIgnoreCase)) {
                cleaned += CleanOldVersions(savedOldDir, target);
            }

            SaveInstallDir(baseDir);

            string exe = Path.Combine(target, "AGYBox.exe");
            if (createShortcut) {
                dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                dynamic link = shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "绅士魔盒.lnk"));
                link.TargetPath = exe;
                link.WorkingDirectory = target;
                link.IconLocation = exe + ",0";
                link.Save();
            }

            if (!HasWebView2Runtime()) {
                const string wvUrl = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
                string wvMsg = "已安装到：" + target + "\n";
                if (cleaned > 0) wvMsg += "并自动卸载清理了 " + cleaned + " 个旧版本（游戏库与设置已保留）。\n";
                wvMsg += "\n检测到本机缺少微软官方「WebView2 运行时」，直接打开软件可能会提示找不到 WebView2。\n\n点击「是」立即打开微软官方下载页（约 1.7 MB），安装完成后打开桌面「绅士魔盒」即可正常使用！";
                if (MessageBox.Show(wvMsg, "缺少 WebView2 运行环境 · 绅士魔盒", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes) {
                    try { Process.Start(wvUrl); } catch { MessageBox.Show("请手动访问：\n" + wvUrl, "绅士魔盒"); }
                }
                return;
            }

            string msg = "已安装到：" + target + "\n";
            if (cleaned > 0) msg += "并自动卸载清理了 " + cleaned + " 个旧版本（游戏库与设置已保留）。\n";
            msg += "\n现在打开绅士魔盒吗？";
            if (MessageBox.Show(msg, "绅士魔盒", MessageBoxButtons.YesNo) == DialogResult.Yes) Process.Start(exe);
        } catch (Exception ex) {
            MessageBox.Show(ex.Message, "安装失败");
        }
    }

    static bool HasWebView2Runtime() {
        string[] paths = {
            @"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
            @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
        };
        foreach (string p in paths) {
            try {
                using (var k = Registry.LocalMachine.OpenSubKey(p)) {
                    var v = k == null ? null : k.GetValue("pv") as string;
                    if (!string.IsNullOrEmpty(v) && v != "0.0.0.0") return true;
                }
            } catch { }
            try {
                using (var k = Registry.CurrentUser.OpenSubKey(p)) {
                    var v = k == null ? null : k.GetValue("pv") as string;
                    if (!string.IsNullOrEmpty(v) && v != "0.0.0.0") return true;
                }
            } catch { }
        }
        return false;
    }
}
