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
        Text="绅士魔盒 · AGY Box 3.4";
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
    const string WebView2DownloadUrl="https://go.microsoft.com/fwlink/p/?LinkId=2124703";
    static bool HasWebView2(){
        try {
            var v=CoreWebView2Environment.GetAvailableBrowserVersionString();
            return !string.IsNullOrEmpty(v);
        } catch { return false; }
    }
    void PromptWebView2Download(){
        var r=MessageBox.Show(this,
            "检测到当前电脑缺少微软官方「WebView2 运行时」，魔盒界面无法显示。\n\n" +
            "点击「是」将自动打开微软官方下载页（仅约 1.7 MB），安装完成后重新打开魔盒即可正常使用！\n\n" +
            "常见于 Win10 / LTSC 精简版或卸载过 Edge 组件的系统。",
            "缺少 WebView2 运行环境 · 绅士魔盒",
            MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning);
        if(r==DialogResult.Yes){
            try { Process.Start(WebView2DownloadUrl); } catch { MessageBox.Show("请手动打开浏览器访问：\n"+WebView2DownloadUrl,"绅士魔盒"); }
        }
    }
    async void Open(object sender,EventArgs args){
        try{
            if(!HasWebView2()){
                PromptWebView2Download();
                Close();
                return;
            }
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
                if(e.Uri.StartsWith("mailto:2196618702@qq.com")
                    || e.Uri.StartsWith("https://github.com/laohuaishujie-max/AGY-H-Game-Trainer/")
                    || e.Uri.StartsWith("https://github.com/laohuaishujie-max/AGYBox-Mobile")
                    || e.Uri.StartsWith("https://mtool.app/")
                    || e.Uri.StartsWith("https://pan.baidu.com/")
                    || e.Uri.StartsWith("https://ghfast.top/")
                    || e.Uri.StartsWith("https://go.microsoft.com/")){
                    try {Process.Start(e.Uri);} catch {MessageBox.Show("请先配置默认浏览器或邮箱客户端。");}
                }
            };
            browser.AllowExternalDrop=true;
            browser.CoreWebView2.WebMessageReceived+=async (s,e)=>{
                try {
                    var paths=new System.Collections.Generic.List<string>();
                    if(e.AdditionalObjects!=null){
                        foreach(var obj in e.AdditionalObjects){
                            var f=obj as CoreWebView2File;
                            if(f!=null && !string.IsNullOrEmpty(f.Path)) paths.Add(f.Path);
                        }
                    }
                    if(paths.Count>0){
                        var sb=new System.Text.StringBuilder("[");
                        for(int i=0;i<paths.Count;i++){
                            if(i>0) sb.Append(",");
                            sb.Append("\"").Append(paths[i].Replace("\\","\\\\").Replace("\"","\\\"")).Append("\"");
                        }
                        sb.Append("]");
                        await browser.CoreWebView2.ExecuteScriptAsync("window.__agyOnDropPaths && window.__agyOnDropPaths("+sb.ToString()+");");
                    }
                } catch {}
            };
            browser.Source=new Uri("http://127.0.0.1:18473/");
        } catch(WebView2RuntimeNotFoundException){
            if(!IsDisposed){ PromptWebView2Download(); Close(); }
        } catch(Exception ex){
            if(!IsDisposed){
                if(ex.Message!=null && ex.Message.IndexOf("Webview2",StringComparison.OrdinalIgnoreCase)>=0){
                    PromptWebView2Download();
                } else {
                    MessageBox.Show(ex.Message,"绅士魔盒");
                }
                Close();
            }
        }
    }
}
