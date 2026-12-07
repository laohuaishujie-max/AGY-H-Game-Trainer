using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;

class Standalone {
    [STAThread]
    static int Main() {
        try {
            var data = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "AGYTrainer");
            var folder = Path.Combine(data, "Community-1.2.0");
            if (!Directory.Exists(folder)) {
                Directory.CreateDirectory(data);
                var temp = Directory.CreateDirectory(Path.Combine(data, Guid.NewGuid().ToString("N"))).FullName;
                try {
                    using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
                    using (var zip = new ZipArchive(stream))
                        zip.ExtractToDirectory(temp);
                    try { Directory.Move(temp, folder); }
                    catch (IOException) { if (!Directory.Exists(folder)) throw; }
                } finally { if (Directory.Exists(temp)) Directory.Delete(temp, true); }
            }
            var start = new ProcessStartInfo(Path.Combine(folder, "AGYTrainer.exe"));
            start.WorkingDirectory = folder;
            start.UseShellExecute = false;
            start.EnvironmentVariables["AGY_DATA_DIR"] = data;
            using (var launcher = Process.Start(start)) {
                launcher.WaitForExit();
                return launcher.ExitCode;
            }
        } catch (Exception error) {
            MessageBox.Show("无法打开修改器。\n" + error.Message, "AGY RPG 修改器", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
