using System;
using System.IO;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;
class Box : Form {
    Process service;
    WebView2 browser = new WebView2();
    readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    [STAThread] static void Main() {
        Application.EnableVisualStyles();
        Application.Run(new Box());
    }
    Box(){
        Text="绅士魔盒 · AGY Box 3.0";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition=FormStartPosition.CenterScreen;
        ClientSize=new Size(1280,800);
        MinimumSize=new Size(960,660);
        browser.Dock=DockStyle.Fill;
        Controls.Add(browser);
        Shown+=Open;
        FormClosed+=delegate {
            if(service!=null && !service.HasExited) service.Kill();
        };
    }
    async void Open(object sender,EventArgs args){
        try{
            var start=new ProcessStartInfo(Path.Combine(root,"node.exe"),"server.js");
            start.WorkingDirectory=root;
            start.UseShellExecute=false;
            start.RedirectStandardOutput=true;
            start.CreateNoWindow=true;
            start.EnvironmentVariables["AGY_DATA_DIR"]=Directory.CreateDirectory(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AGYTrainer")).FullName;
            start.EnvironmentVariables["AGY_NO_BROWSER"]="1";
            start.EnvironmentVariables["AGY_PORT"]="18473";
            service=Process.Start(start);
            var ready=await service.StandardOutput.ReadLineAsync();
            if(ready==null) throw new Exception("本地服务启动失败。如果旧版修改器正在后台，请先退出旧版或重启电脑后再试。");
            var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AGYBoxWebView"));
            await browser.EnsureCoreWebView2Async(env);
            browser.CoreWebView2.NavigationStarting+=(s,e)=>{
                if(e.Uri.StartsWith("http://127.0.0.1:18473/")) return;
                e.Cancel=true;
                if(e.Uri.StartsWith("mailto:2196618702@qq.com") || e.Uri.StartsWith("https://github.com/laohuaishujie-max/AGY-H-Game-Trainer/") || e.Uri.StartsWith("https://mtool.app/")){
                    try {Process.Start(e.Uri);} catch {MessageBox.Show("请先配置默认浏览器或邮箱客户端。");}
                }
            };
            browser.Source=new Uri("http://127.0.0.1:18473/");
        } catch(Exception ex){if(!IsDisposed){MessageBox.Show(ex.Message,"绅士魔盒"); Close();}}
    }
}
