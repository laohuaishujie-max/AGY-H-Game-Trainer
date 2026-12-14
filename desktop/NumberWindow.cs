using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

// The only target is the local Unity player started by this window.
// Neither addresses nor process IDs are accepted as input or exported.
sealed class GameNumbers {
    readonly Process game;
    List<long> hits = new List<long>();
    int previous;
    bool narrowed;
    public int Count { get { return hits.Count; } }
    public bool Ready { get { return narrowed && hits.Count == 1 && !game.HasExited; } }
    public GameNumbers(Process child) { game = child; }

    [StructLayout(LayoutKind.Sequential)]
    struct Region {
        public IntPtr start, allocation;
        public uint initialProtection;
        public UIntPtr size;
        public uint state, protection, type;
    }
    [DllImport("kernel32.dll")]
    static extern UIntPtr VirtualQueryEx(IntPtr handle, IntPtr address, out Region info, UIntPtr size);
    [DllImport("kernel32.dll")]
    static extern bool ReadProcessMemory(IntPtr handle, IntPtr address, [Out] byte[] data, UIntPtr size, out UIntPtr read);
    [DllImport("kernel32.dll")]
    static extern bool WriteProcessMemory(IntPtr handle, IntPtr address, byte[] data, UIntPtr size, out UIntPtr written);

    static bool Writable(Region r) {
        return r.state == 0x1000 && r.type == 0x20000 && r.protection == 4;
    }
    readonly UIntPtr regionSize = (UIntPtr)Marshal.SizeOf(typeof(Region));
    bool Read(long address, byte[] buf, int length) {
        UIntPtr bytes;
        return ReadProcessMemory(game.Handle, new IntPtr(address), buf, (UIntPtr)length, out bytes)
            && bytes.ToUInt64() == (ulong)length;
    }
    public void Search(int value, bool refine, CancellationToken cancel) {
        narrowed=false;
        if(!refine)hits.Clear();
        if (game.HasExited) throw new Exception("游戏已退出。请从魔盒重新启动。");
        if (value < 0 || (!refine && value == 0)) throw new Exception("首次请输入大于 0 的整数。");
        if (refine && (hits.Count == 0 || previous == value)) throw new Exception("请在游戏中改变数值，再输入新的数字。");
        var next = new List<long>();
        if (refine) {
            var buf = new byte[4];
            foreach (long pos in hits) {
                cancel.ThrowIfCancellationRequested();
                if (Read(pos,buf,4) && BitConverter.ToInt32(buf,0)==value) next.Add(pos);
            }
        } else {
            var buf = new byte[1024*1024];
            long end = 0, scanned = 0;
            Region r;
            while (VirtualQueryEx(game.Handle,new IntPtr(end),out r,regionSize)!=UIntPtr.Zero) {
                long start = r.start.ToInt64();
                long limit = start + (long)r.size.ToUInt64();
                if (limit <= end) break;
                end = limit;
                if (!Writable(r)) continue;
                for (long pos=start; pos<end; pos+=buf.Length) {
                    cancel.ThrowIfCancellationRequested();
                    int len=(int)Math.Min(buf.Length,end-pos);
                    if (!Read(pos,buf,len)) continue;
                    scanned+=len;
                    for(int j=0;j+4<=len;j+=4) {
                        if (buf[j]!=(byte)value || BitConverter.ToInt32(buf,j)!=value) continue;
                        if (next.Count>=250000) throw new Exception("匹配过多。请先改变余额，换一个较大的数值重新搜索。");
                        next.Add(pos+j);
                    }
                }
            }
            if(scanned==0) throw new Exception("没有可读取的游戏数据，当前环境不支持。");
        }
        if (game.HasExited) throw new Exception("游戏已退出，搜索已停止。");
        hits=next; previous=value; narrowed=refine;
    }
    public void Write(int value) {
        if (!Ready || value<0 || value==previous) throw new Exception("请先筛选到唯一结果，并输入不同的新值。");
        long pos=hits[0];
        Region r; UIntPtr bytes;
        byte[] buf=new byte[4];
        narrowed=false;
        if (VirtualQueryEx(game.Handle,new IntPtr(pos),out r,regionSize)==UIntPtr.Zero || !Writable(r)
            || !Read(pos,buf,4) || BitConverter.ToInt32(buf,0)!=previous)
            throw new Exception("原数值或游戏状态已变化，未写入。请重新搜索。");
        if (!WriteProcessMemory(game.Handle,new IntPtr(pos),BitConverter.GetBytes(value),(UIntPtr)4,out bytes)
            || bytes.ToUInt64()!=4 || !Read(pos,buf,4) || BitConverter.ToInt32(buf,0)!=value)
            throw new Exception("无法确认写入结果，请返回游戏核对。");
        previous=value;
        narrowed=true;
    }
}

sealed class NumberWindow : Form {
    readonly Process game;
    readonly GameNumbers numbers;
    readonly NumericUpDown current = Field(), target = Field();
    readonly Button first = ButtonFor("首次搜索"), next = ButtonFor("再次筛选"), apply = ButtonFor("写入并回读");
    readonly Label status = new Label {AutoSize=true, MaximumSize=new Size(500,0)};
    readonly CancellationTokenSource cancel = new CancellationTokenSource();
    static NumericUpDown Field() {return new NumericUpDown {Width=156,Maximum=int.MaxValue,Font=new Font("Microsoft YaHei",12)};}
    static Button ButtonFor(string label) {
        return new Button {Text=label,AutoSize=true,FlatStyle=FlatStyle.Flat,Padding=new Padding(7,1,7,1),BackColor=Color.FromArgb(32,80,70),ForeColor=Color.White};
    }
    static FlowLayoutPanel Row(string label,Control field,params Button[] buttons) {
        var row=new FlowLayoutPanel {AutoSize=true,WrapContents=false,Margin=new Padding(0,8,0,8)};
        row.Controls.Add(new Label {Text=label,AutoSize=true,Margin=new Padding(0,7,12,0)});
        row.Controls.Add(field);
        row.Controls.AddRange(buttons);
        return row;
    }
    NumberWindow(Process child) {
        game=child;
        numbers=new GameNumbers(child);
        Text="绅士魔盒 · 单机数值搜索";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition=FormStartPosition.CenterScreen;
        AutoSize=true; AutoSizeMode=AutoSizeMode.GrowAndShrink;
        MaximizeBox=false;
        Font=new Font("Microsoft YaHei",10);
        BackColor=Color.FromArgb(249,248,241); ForeColor=Color.FromArgb(23,68,60);
        var panel=new FlowLayoutPanel {FlowDirection=FlowDirection.TopDown,AutoSize=true,WrapContents=false,Padding=new Padding(22)};
        panel.Controls.Add(new Label {Text=game.ProcessName+"  ·  32 位整数",AutoSize=true,MaximumSize=new Size(510,0),Font=new Font(Font.FontFamily,14,FontStyle.Bold)});
        panel.Controls.Add(new Label {AutoSize=true,MaximumSize=new Size(505,0),Text="进入单机存档后输入金币余额。消费或获得金币后，输入变化后的余额并再次筛选，直到只剩一项。切换存档后请重新搜索。"});
        panel.Controls.Add(Row("当前数值",current,first,next));
        panel.Controls.Add(Row("目标数值",target,apply));
        panel.Controls.Add(status);
        Controls.Add(panel);
        status.Text="请先另存进度。唯一匹配仍可能是显示缓存，修改后请在游戏内确认。";
        next.Enabled=apply.Enabled=false;
        first.Click+=async delegate {await Scan(false);};
        next.Click+=async delegate {await Scan(true);};
        apply.Click+=delegate {
            if(MessageBox.Show(this,"只写入当前游戏的一个整数，可能误改。已另存进度，确认改成 "+target.Value+"？",Text,MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            try {numbers.Write((int)target.Value);current.Value=target.Value;status.Text="已回读 "+target.Value+"，请回到游戏核对实际余额。";}
            catch(Exception e){status.Text=e.Message;}
            UpdateButtons();
        };
        FormClosing+=delegate {cancel.Cancel();};
        game.SynchronizingObject=this;
        game.Exited+=delegate {if(!IsDisposed)Close();};
        Shown+=delegate {game.EnableRaisingEvents=true;if(game.HasExited)Close();};
    }
    void UpdateButtons(){
        first.Enabled=current.Enabled=true;
        next.Enabled=numbers.Count>0;
        apply.Enabled=numbers.Ready;
    }
    async Task Scan(bool refine){
        int value=(int)current.Value;
        first.Enabled=next.Enabled=apply.Enabled=current.Enabled=false;
        status.Text="搜索中…";
        try{
            await Task.Run(()=>numbers.Search(value,refine,cancel.Token));
            status.Text=numbers.Count==0?"未找到匹配值。请核对余额或重新搜索。":
                numbers.Ready?"仅剩 1 项。请输入目标值，写入前请确认已备份。":
                "匹配 "+numbers.Count+" 项。请改变游戏里的数值，再次筛选。";
        }catch(Exception e){if(!IsDisposed)status.Text=e.Message;}
        if(!IsDisposed)UpdateButtons();
    }
    [STAThread] static void Main(string[] args){
        Application.EnableVisualStyles();
        try{
            if(args.Length!=1 || !Path.IsPathRooted(args[0]) || !args[0].EndsWith(".exe",StringComparison.OrdinalIgnoreCase))return;
            string exe=Path.GetFullPath(args[0]), stem=Path.GetFileNameWithoutExtension(exe);
            string dir=Path.GetDirectoryName(exe);
            if(!File.Exists(Path.Combine(dir,"UnityPlayer.dll")) || !File.Exists(Path.Combine(dir,stem+"_Data","app.info")) || !File.Exists(exe))return;
            bool created;
            using(var gate=new Mutex(true,"Local\\AGY-Unity-"+stem,out created)){
                if(!created || Process.GetProcessesByName(stem).Length>0){
                    MessageBox.Show("游戏已启动，请先退出游戏再使用「启动并搜索数值」。");return;
                }
                using(var child=Process.Start(new ProcessStartInfo(exe){UseShellExecute=false,WorkingDirectory=dir})){
                    Application.Run(new NumberWindow(child));
                }
            }
        }catch(Exception e){MessageBox.Show(e.Message,"绅士魔盒");}
    }
}
