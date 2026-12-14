using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Windows.Forms;
using System.Reflection;
class Setup {
 [STAThread] static void Main(){
    string target=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AGYBox","2.0-beta7.1");
    if(MessageBox.Show("安装绅士魔盒 2.0 Beta 7.1并创建桌面快捷方式？\n\n"+target+"\n需要 Microsoft Edge WebView2 运行时。","绅士魔盒",MessageBoxButtons.OKCancel)!=DialogResult.OK)return;
    try{
        Directory.CreateDirectory(Path.GetDirectoryName(target));
        if(!Directory.Exists(target)){
            string temp=target+"-"+Guid.NewGuid().ToString("N");
            using(var source=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
            using(var zip=new ZipArchive(source))zip.ExtractToDirectory(temp);
            Directory.Move(temp,target);
        }
        string exe=Path.Combine(target,"AGYBox.exe");
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link=shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"绅士魔盒.lnk"));
        link.TargetPath=exe;link.WorkingDirectory=target;link.IconLocation=exe+",0";link.Save();
        if(MessageBox.Show("已安装。现在打开绅士魔盒吗？","绅士魔盒",MessageBoxButtons.YesNo)==DialogResult.Yes)Process.Start(exe);
    }catch(Exception ex){MessageBox.Show(ex.Message,"安装失败");}
 }
}
