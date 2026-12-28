using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

enum ValueKind {
    Int32 = 0,
    Float = 1,
    Double = 2,
    Int16 = 3,
    Auto = 4,
    V8Smi = 5
}

enum CompareOp {
    Exact,
    Unknown,
    Increased,
    Decreased,
    Unchanged,
    Changed
}

struct HitItem {
    public long Address;
    public ValueKind Kind;
    public double LastValue;
}

sealed class LockedEntry {
    public long Address;
    public ValueKind Kind;
    public double Value;
    public string Label;
}

// Local offline single-player memory scanner for the child game process started by this window.
sealed class GameNumbers {
    readonly Process game;
    readonly bool isChromium;
    List<HitItem> hits = new List<HitItem>();
    List<SnapshotChunk> snapshot = new List<SnapshotChunk>();
    readonly List<LockedEntry> locks = new List<LockedEntry>();
    readonly object lockSync = new object();
    ValueKind kind = ValueKind.Int32;
    double previous;
    bool narrowed;
    bool hasSnapshot;
    const long MaxSnapshotBytes = 512L * 1024 * 1024;
    const int MaxHits = 300000;

    sealed class SnapshotChunk {
        public long Start;
        public byte[] Data;
    }

    public int Count { get { return hasSnapshot ? -1 : hits.Count; } }
    public bool HasSnapshot { get { return hasSnapshot; } }
    public bool HasCandidates { get { return hasSnapshot || hits.Count > 0; } }
    public bool Ready { get { return !hasSnapshot && narrowed && hits.Count == 1 && !game.HasExited; } }
    public ValueKind CurrentKind { get { return kind; } }
    public IReadOnlyList<HitItem> Hits { get { return hits; } }

    public GameNumbers(Process child, bool chromium = false) { game = child; isChromium = chromium; }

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
        return r.state == 0x1000 && r.type == 0x20000 && (r.protection == 4 || r.protection == 0x40);
    }
    readonly UIntPtr regionSize = (UIntPtr)Marshal.SizeOf(typeof(Region));

    static int WidthOf(ValueKind k) {
        switch (k) {
            case ValueKind.Int16: return 2;
            case ValueKind.Double: return 8;
            default: return 4;
        }
    }

    static double Decode(byte[] buf, int offset, ValueKind k) {
        switch (k) {
            case ValueKind.Int16: return BitConverter.ToInt16(buf, offset);
            case ValueKind.Float: return BitConverter.ToSingle(buf, offset);
            case ValueKind.Double: return BitConverter.ToDouble(buf, offset);
            case ValueKind.V8Smi: {
                int raw = BitConverter.ToInt32(buf, offset);
                return (raw & 1) == 0 ? (double)(raw >> 1) : double.NaN;
            }
            default: return BitConverter.ToInt32(buf, offset);
        }
    }

    static byte[] Encode(double value, ValueKind k) {
        switch (k) {
            case ValueKind.Int16:
                if (value < short.MinValue || value > short.MaxValue) throw new Exception("16 位整数范围为 -32768 到 32767。");
                return BitConverter.GetBytes((short)Math.Round(value));
            case ValueKind.V8Smi:
                if (value < -1073741824 || value > 1073741823) throw new Exception("V8 整数范围为 -1073741824 到 1073741823。");
                return BitConverter.GetBytes(((int)Math.Round(value)) << 1);
            case ValueKind.Float:
                if (double.IsNaN(value) || double.IsInfinity(value)) throw new Exception("请输入有效小数。");
                return BitConverter.GetBytes((float)value);
            case ValueKind.Double:
                if (double.IsNaN(value) || double.IsInfinity(value)) throw new Exception("请输入有效小数。");
                return BitConverter.GetBytes(value);
            default:
                if (value < int.MinValue || value > int.MaxValue) throw new Exception("32 位整数超出范围。");
                return BitConverter.GetBytes((int)Math.Round(value));
        }
    }

    static bool MatchesExact(double actual, double target, ValueKind k, bool fuzzyFloat) {
        if (double.IsNaN(actual) || double.IsInfinity(actual)) return false;
        if (k == ValueKind.Float || k == ValueKind.Double) {
            double tol = fuzzyFloat ? 0.5 : 0.01;
            return Math.Abs(actual - target) < tol;
        }
        return actual == Math.Round(target);
    }

    static bool MatchesCompare(double cur, double prev, CompareOp op, ValueKind k) {
        if (double.IsNaN(cur) || double.IsInfinity(cur) || double.IsNaN(prev) || double.IsInfinity(prev)) return false;
        double eps = (k == ValueKind.Float || k == ValueKind.Double) ? 1e-4 : 0.0;
        switch (op) {
            case CompareOp.Increased: return cur > prev + eps;
            case CompareOp.Decreased: return cur < prev - eps;
            case CompareOp.Unchanged: return Math.Abs(cur - prev) <= eps;
            case CompareOp.Changed: return Math.Abs(cur - prev) > eps;
            default: return false;
        }
    }

    bool Read(long address, byte[] buf, int length) {
        UIntPtr bytes;
        return ReadProcessMemory(game.Handle, new IntPtr(address), buf, (UIntPtr)length, out bytes)
            && bytes.ToUInt64() == (ulong)length;
    }

    public bool TryReadBytes(long address, byte[] buf) {
        if (game.HasExited || buf == null || buf.Length == 0) return false;
        return Read(address, buf, buf.Length);
    }

    public bool TryReadValue(long address, ValueKind k, out double value) {
        value = 0;
        if (game.HasExited) return false;
        int w = WidthOf(k);
        var buf = new byte[w];
        if (!Read(address, buf, w)) return false;
        value = Decode(buf, 0, k);
        return !double.IsNaN(value) && !double.IsInfinity(value);
    }

    // Backward-compatible Int32 exact search used by TestNumbers.cs.
    public void Search(int value, bool refine, CancellationToken cancel) {
        if (value < 0 || (!refine && value == 0)) throw new Exception("首次请输入大于 0 的整数。");
        if (refine && (hits.Count == 0 || previous == value)) throw new Exception("请在游戏中改变数值，再输入新的数字。");
        Scan(ValueKind.Int32, CompareOp.Exact, value, refine, false, cancel);
    }

    static bool InSmartHpRange(double prev, double cur, ValueKind k) {
        double minPrev = (k == ValueKind.Float || k == ValueKind.Double) ? 0.1 : 1.0;
        return prev >= minPrev && prev <= 10000.0 && cur >= 0.0 && cur <= 10000.0;
    }

    public void Scan(ValueKind targetKind, CompareOp op, double value, bool refine, bool fuzzyFloat, CancellationToken cancel, bool smartHpFilter = false) {
        narrowed = false;
        if (game.HasExited) throw new Exception("游戏已退出。请从魔盒重新启动。");
        if (!refine) {
            hits.Clear();
            snapshot.Clear();
            hasSnapshot = false;
            kind = targetKind;
        }
        int width = WidthOf(kind);

        if (op == CompareOp.Unknown) {
            if (refine) throw new Exception("「未知初始值」仅用于首次扫描。");
            var chunks = new List<SnapshotChunk>();
            long end = 0, total = 0;
            Region r;
            while (VirtualQueryEx(game.Handle, new IntPtr(end), out r, regionSize) != UIntPtr.Zero) {
                long start = r.start.ToInt64();
                long limit = start + (long)r.size.ToUInt64();
                if (limit <= end) break;
                end = limit;
                if (!Writable(r)) continue;
                for (long pos = start; pos < end; pos += 1024 * 1024) {
                    cancel.ThrowIfCancellationRequested();
                    int len = (int)Math.Min(1024 * 1024, end - pos);
                    if (total + len > MaxSnapshotBytes) break;
                    var buf = new byte[len];
                    if (!Read(pos, buf, len)) continue;
                    chunks.Add(new SnapshotChunk { Start = pos, Data = buf });
                    total += len;
                }
                if (total >= MaxSnapshotBytes) break;
            }
            if (chunks.Count == 0) throw new Exception("没有可读取的游戏数据，当前环境不支持。");
            snapshot = chunks;
            hasSnapshot = true;
            return;
        }

        var next = new List<HitItem>();
        if (refine && hasSnapshot) {
            bool isAuto = kind == ValueKind.Auto;
            foreach (var chunk in snapshot) {
                cancel.ThrowIfCancellationRequested();
                var curBuf = new byte[chunk.Data.Length];
                if (!Read(chunk.Start, curBuf, curBuf.Length)) continue;
                if (isAuto) {
                    for (int j = 0; j + 4 <= curBuf.Length; j += 4) {
                        double pI = Decode(chunk.Data, j, ValueKind.Int32);
                        double cI = Decode(curBuf, j, ValueKind.Int32);
                        if ((!smartHpFilter || InSmartHpRange(pI, cI, ValueKind.Int32)) && (op == CompareOp.Exact ? MatchesExact(cI, value, ValueKind.Int32, false) : MatchesCompare(cI, pI, op, ValueKind.Int32))) {
                            if (next.Count >= MaxHits) throw new Exception("匹配过多（超过 30 万项）。请再改变一次数值，或改用精确数值搜索。");
                            next.Add(new HitItem { Address = chunk.Start + j, Kind = ValueKind.Int32, LastValue = cI });
                        }
                        double pF = Decode(chunk.Data, j, ValueKind.Float);
                        double cF = Decode(curBuf, j, ValueKind.Float);
                        if (Math.Abs(cF) < 1e9 && Math.Abs(pF) < 1e9 && (!smartHpFilter || InSmartHpRange(pF, cF, ValueKind.Float)) && (op == CompareOp.Exact ? MatchesExact(cF, value, ValueKind.Float, fuzzyFloat) : MatchesCompare(cF, pF, op, ValueKind.Float))) {
                            if (next.Count >= MaxHits) throw new Exception("匹配过多（超过 30 万项）。请再改变一次数值，或改用精确数值搜索。");
                            next.Add(new HitItem { Address = chunk.Start + j, Kind = ValueKind.Float, LastValue = cF });
                        }
                    }
                } else {
                    for (int j = 0; j + width <= curBuf.Length; j += width) {
                        double prevVal = Decode(chunk.Data, j, kind);
                        double curVal = Decode(curBuf, j, kind);
                        if (smartHpFilter && !InSmartHpRange(prevVal, curVal, kind)) continue;
                        bool ok = op == CompareOp.Exact
                            ? MatchesExact(curVal, value, kind, fuzzyFloat)
                            : MatchesCompare(curVal, prevVal, op, kind);
                        if (!ok) continue;
                        if (next.Count >= MaxHits) throw new Exception("匹配过多（超过 30 万项）。请再改变一次数值，或改用精确数值搜索。");
                        next.Add(new HitItem { Address = chunk.Start + j, Kind = kind, LastValue = curVal });
                    }
                }
            }
            snapshot.Clear();
            hasSnapshot = false;
        } else if (refine) {
            if (hits.Count == 0) throw new Exception("请先执行首次搜索。");
            var buf = new byte[8];
            foreach (var h in hits) {
                cancel.ThrowIfCancellationRequested();
                int hw = WidthOf(h.Kind);
                if (!Read(h.Address, buf, hw)) continue;
                double curVal = Decode(buf, 0, h.Kind);
                bool ok = op == CompareOp.Exact
                    ? MatchesExact(curVal, value, h.Kind, fuzzyFloat)
                    : MatchesCompare(curVal, h.LastValue, op, h.Kind);
                if (ok) next.Add(new HitItem { Address = h.Address, Kind = h.Kind, LastValue = curVal });
            }
        } else {
            if (op != CompareOp.Exact) throw new Exception("首次扫描请选择「精确数值」或「未知初始值」。");
            var buf = new byte[1024 * 1024];
            long end = 0, scanned = 0;
            bool isAuto = kind == ValueKind.Auto;
            bool isIntValue = Math.Abs(value - Math.Round(value)) < 1e-6 && value >= int.MinValue && value <= int.MaxValue;
            int targetInt = isIntValue ? (int)Math.Round(value) : 0;
            byte firstByte = (byte)targetInt;
            Region r;
            while (VirtualQueryEx(game.Handle, new IntPtr(end), out r, regionSize) != UIntPtr.Zero) {
                long start = r.start.ToInt64();
                long limit = start + (long)r.size.ToUInt64();
                if (limit <= end) break;
                end = limit;
                if (!Writable(r)) continue;
                for (long pos = start; pos < end; pos += buf.Length) {
                    cancel.ThrowIfCancellationRequested();
                    int len = (int)Math.Min(buf.Length, end - pos);
                    if (!Read(pos, buf, len)) continue;
                    scanned += len;
                    if (isAuto) {
                        for (int j = 0; j + 4 <= len; j += 4) {
                            if (isChromium && isIntValue && targetInt >= -1073741824 && targetInt <= 1073741823) {
                            int smiRaw = targetInt << 1;
                            if (buf[j] == (byte)smiRaw) {
                                int raw = BitConverter.ToInt32(buf, j);
                                if (raw == smiRaw) {
                                    if (next.Count >= MaxHits) throw new Exception("匹配过多。请换一个较大的数值重新搜索。");
                                    next.Add(new HitItem { Address = pos + j, Kind = ValueKind.V8Smi, LastValue = targetInt });
                                }
                            }
                        }
                        if (isIntValue && buf[j] == firstByte) {
                                int iv = BitConverter.ToInt32(buf, j);
                                if (iv == targetInt) {
                                    if (next.Count >= MaxHits) throw new Exception("匹配过多。请换一个较大的数值重新搜索。");
                                    next.Add(new HitItem { Address = pos + j, Kind = ValueKind.Int32, LastValue = iv });
                                }
                            }
                            float fv = BitConverter.ToSingle(buf, j);
                            if (MatchesExact(fv, value, ValueKind.Float, fuzzyFloat)) {
                                if (next.Count >= MaxHits) throw new Exception("匹配过多。请换一个较大的数值重新搜索。");
                                next.Add(new HitItem { Address = pos + j, Kind = ValueKind.Float, LastValue = fv });
                            }
                            if ((j & 7) == 0 && j + 8 <= len) {
                                double dv = BitConverter.ToDouble(buf, j);
                                if (MatchesExact(dv, value, ValueKind.Double, fuzzyFloat)) {
                                    if (next.Count >= MaxHits) throw new Exception("匹配过多。请换一个较大的数值重新搜索。");
                                    next.Add(new HitItem { Address = pos + j, Kind = ValueKind.Double, LastValue = dv });
                                }
                            }
                        }
                    } else {
                        for (int j = 0; j + width <= len; j += width) {
                            if (kind == ValueKind.Int32 && buf[j] != firstByte) continue;
                            double actual = Decode(buf, j, kind);
                            if (!MatchesExact(actual, value, kind, fuzzyFloat)) continue;
                            if (next.Count >= MaxHits) throw new Exception("匹配过多。请换一个较大的数值重新搜索。");
                            next.Add(new HitItem { Address = pos + j, Kind = kind, LastValue = actual });
                        }
                    }
                }
            }
            if (scanned == 0) throw new Exception("没有可读取的游戏数据，当前环境不支持。");
        }
        if (game.HasExited) throw new Exception("游戏已退出，搜索已停止。");
        hits = next;
        previous = value;
        narrowed = refine;
    }

    // Backward-compatible single write used by TestNumbers.cs.
    public void Write(int value) {
        if (!Ready || value < 0 || value == previous) throw new Exception("请先筛选到唯一结果，并输入不同的新值。");
        WriteAddress(hits[0].Address, ValueKind.Int32, value, true, previous);
        hits[0] = new HitItem { Address = hits[0].Address, Kind = ValueKind.Int32, LastValue = value };
        previous = value;
        narrowed = true;
    }

    public void WriteHit(int index, double value) {
        if (game.HasExited) throw new Exception("游戏已退出。");
        if (index < 0 || index >= hits.Count) throw new Exception("请选择要修改的候选条目。");
        var h = hits[index];
        WriteAddress(h.Address, h.Kind, value, false, 0);
        hits[index] = new HitItem { Address = h.Address, Kind = h.Kind, LastValue = value };
        previous = value;
    }

    public void WriteAddress(long pos, ValueKind k, double value, bool verifyPrevious, double expectedPrev) {
        if (game.HasExited) throw new Exception("游戏已退出。");
        int w = WidthOf(k);
        Region r; UIntPtr bytes;
        byte[] buf = new byte[w];
        if (verifyPrevious) narrowed = false;
        if (VirtualQueryEx(game.Handle, new IntPtr(pos), out r, regionSize) == UIntPtr.Zero || !Writable(r) || !Read(pos, buf, w))
            throw new Exception("目标内存状态已变化，未写入。请重新搜索。");
        if (verifyPrevious && !MatchesExact(Decode(buf, 0, k), expectedPrev, k, false))
            throw new Exception("原数值或游戏状态已变化，未写入。请重新搜索。");
        byte[] encoded = Encode(value, k);
        if (!WriteProcessMemory(game.Handle, new IntPtr(pos), encoded, (UIntPtr)w, out bytes)
            || bytes.ToUInt64() != (ulong)w || !Read(pos, buf, w))
            throw new Exception("无法确认写入结果，请返回游戏核对。");
        if (!MatchesExact(Decode(buf, 0, k), value, k, false))
            throw new Exception("无法确认写入结果，请返回游戏核对。");
    }

    public void SetLock(long address, ValueKind k, double value, string label) {
        WriteAddress(address, k, value, false, 0);
        lock (lockSync) {
            var existing = locks.Find(x => x.Address == address);
            if (existing != null) {
                existing.Kind = k;
                existing.Value = value;
                existing.Label = label;
            } else {
                locks.Add(new LockedEntry { Address = address, Kind = k, Value = value, Label = label });
            }
        }
    }

    public void RemoveLock(long address) {
        lock (lockSync) locks.RemoveAll(x => x.Address == address);
    }

    public bool IsLocked(long address) {
        lock (lockSync) return locks.Exists(x => x.Address == address);
    }

    public List<LockedEntry> GetLocks() {
        lock (lockSync) return new List<LockedEntry>(locks);
    }

    public void ReplaceHits(List<HitItem> items) {
        snapshot.Clear();
        hasSnapshot = false;
        hits = items ?? new List<HitItem>();
        narrowed = hits.Count > 0;
    }

    public void TickLocks() {
        if (game.HasExited) return;
        List<LockedEntry> copy;
        lock (lockSync) {
            if (locks.Count == 0) return;
            copy = new List<LockedEntry>(locks);
        }
        foreach (var entry in copy) {
            try {
                byte[] encoded = Encode(entry.Value, entry.Kind);
                UIntPtr written;
                WriteProcessMemory(game.Handle, new IntPtr(entry.Address), encoded, (UIntPtr)encoded.Length, out written);
            } catch { }
        }
    }
}

sealed class NumberWindow : Form {
    readonly Process game;
    readonly GameNumbers numbers;
    readonly bool attachedMode;
    readonly ComboBox typeBox = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 186 };
    readonly TextBox current = new TextBox { Width = 140, Font = new Font("Microsoft YaHei", 11) };
    readonly TextBox target = new TextBox { Width = 128, Font = new Font("Microsoft YaHei", 11) };
    readonly CheckBox fuzzyCheck = new CheckBox { Text = "小数取整近似", AutoSize = true, Checked = true };
    readonly CheckBox smartHpCheck = new CheckBox { Text = "血条智能过滤 (1~10000)", AutoSize = true, Checked = true };
    readonly CheckBox topMostCheck = new CheckBox { Text = "窗口置顶", AutoSize = true, Checked = false };
    readonly Button helpBtn = SmallBtn("? 使用教程");
    readonly Button firstBtn = ButtonFor("首次精确搜索");
    readonly Button unknownBtn = ButtonFor("未知初始值");
    readonly Button nextExactBtn = ButtonFor("再次精确筛选");
    readonly Button incBtn = ButtonFor("变大 ↑");
    readonly Button decBtn = ButtonFor("变小 ↓");
    readonly Button sameBtn = ButtonFor("不变 =");
    readonly Button applyBtn = ButtonFor("修改选中");
    readonly Button lockBtn = ButtonFor("锁定/解锁");
    readonly Button applyAllBtn = ButtonFor("全部修改");
    readonly Button lockAllBtn = ButtonFor("全部锁定");
    readonly Button nearbyBtn = ButtonFor("展开附近属性");
    readonly Button clearLockBtn = ButtonFor("清空锁定");
    readonly Button pinBtn = ButtonFor("↓ 加入地址表");
    readonly Button pinRenameBtn = SmallBtn("改备注");
    readonly Button pinWriteBtn = SmallBtn("写入目标值");
    readonly Button pinRemoveBtn = SmallBtn("移除选中");
    readonly Button pinClearBtn = SmallBtn("清空地址表");
    readonly Button saveSchemeBtn = SmallBtn("保存方案");
    readonly Button loadSchemeBtn = SmallBtn("加载方案");
    readonly Button wizMoneyBtn = ButtonFor("改金币/道具");
    readonly Button wizHpBtn = ButtonFor("锁血/锁体力");
    readonly Button wizNearbyBtn = ButtonFor("搜1个改整排");
    readonly Button preset999Btn = SmallBtn("999");
    readonly Button preset9999Btn = SmallBtn("9999");
    readonly Button presetMaxBtn = SmallBtn("999999");
    readonly ListView list = new ListView { View = View.Details, FullRowSelect = true, GridLines = true, Width = 560, Height = 140 };
    readonly ListView pinList = new ListView { View = View.Details, CheckBoxes = true, FullRowSelect = true, GridLines = true, Width = 560, Height = 132 };
    readonly List<SavedEntry> savedEntries = new List<SavedEntry>();
    bool updatingPinChecks;
    int pinTickCount;
    sealed class SavedEntry {
        public long Address;
        public ValueKind Kind;
        public string Label;
    }
    readonly Label status = new Label { AutoSize = true, MaximumSize = new Size(560, 0) };
    readonly System.Windows.Forms.Timer freezeTimer = new System.Windows.Forms.Timer { Interval = 150 };
    readonly CancellationTokenSource cancel = new CancellationTokenSource();

    static Button ButtonFor(string label) {
        return new Button { Text = label, AutoSize = true, FlatStyle = FlatStyle.Flat, Padding = new Padding(8, 2, 8, 2), BackColor = Color.FromArgb(32, 80, 70), ForeColor = Color.White };
    }

    static Button SmallBtn(string label) {
        return new Button { Text = label, AutoSize = true, FlatStyle = FlatStyle.Flat, Padding = new Padding(6, 1, 6, 1), BackColor = Color.FromArgb(232, 238, 232), ForeColor = Color.FromArgb(23, 68, 60) };
    }

    static FlowLayoutPanel Row(params Control[] controls) {
        var row = new FlowLayoutPanel { AutoSize = true, WrapContents = true, MaximumSize = new Size(580, 0), Margin = new Padding(0, 5, 0, 5) };
        row.Controls.AddRange(controls);
        return row;
    }

    static string KindLabel(ValueKind k) {
        switch (k) {
            case ValueKind.Float: return "小数";
            case ValueKind.Double: return "双精度";
            case ValueKind.Int16: return "16位";
            case ValueKind.V8Smi: return "V8整数";
            default: return "整数";
        }
    }

    NumberWindow(Process child, bool attached, bool isChromium) {
        game = child;
        attachedMode = attached;
        numbers = new GameNumbers(child, isChromium);
        Text = "绅士魔盒 · 通用单机数值修改器";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        AutoSize = true; AutoSizeMode = AutoSizeMode.GrowAndShrink;
        MaximizeBox = false;
        Font = new Font("Microsoft YaHei", 9.5f);
        BackColor = Color.FromArgb(249, 248, 241); ForeColor = Color.FromArgb(23, 68, 60);

        typeBox.Items.AddRange(new object[] {
            "自动识别 (整数+小数，推荐)",
            "32位整数 (金币/资源)",
            "Float 小数 (ACT血/体)",
            "Double 双精度",
            "16位整数 (属性/道具)"
        });
        typeBox.SelectedIndex = 0;

        list.Columns.Add("编号", 52);
        list.Columns.Add("类型", 62);
        list.Columns.Add("当前值", 148);
        list.Columns.Add("上次值", 148);
        list.Columns.Add("锁定状态", 132);

        pinList.Columns.Add("锁定", 48);
        pinList.Columns.Add("备注", 132);
        pinList.Columns.Add("地址", 122);
        pinList.Columns.Add("类型", 64);
        pinList.Columns.Add("当前值", 172);

        var panel = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false, Padding = new Padding(18) };
        panel.Controls.Add(new Label {
            Text = game.ProcessName + (attached ? "（已附加运行中游戏）" : "") + "  ·  傻瓜化内存修改",
            AutoSize = true, MaximumSize = new Size(560, 0), Font = new Font(Font.FontFamily, 12.5f, FontStyle.Bold)
        });
        panel.Controls.Add(new Label {
            AutoSize = true, MaximumSize = new Size(560, 0),
            Text = "默认「自动识别」同时搜索整数和小数，无需区分类型：输入当前数字点「首次精确搜索」→ 回游戏花钱/掉血 → 输入新数字点「再次精确筛选」→ 剩少量项后直接点「全部修改」或「全部锁定」即可！"
        });
        panel.Controls.Add(new Label {
            AutoSize = true, MaximumSize = new Size(560, 0),
            Text = "新手直接点下方 3 个快捷向导按钮即可，不用自己选数据类型："
        });
        panel.Controls.Add(Row(wizMoneyBtn, wizHpBtn, wizNearbyBtn));
        panel.Controls.Add(Row(new Label { Text = "搜索模式", AutoSize = true, Margin = new Padding(0, 6, 6, 0) }, typeBox, fuzzyCheck, smartHpCheck, topMostCheck, helpBtn));
        panel.Controls.Add(Row(new Label { Text = "当前数值", AutoSize = true, Margin = new Padding(0, 6, 6, 0) }, current, firstBtn, unknownBtn));
        panel.Controls.Add(Row(nextExactBtn, incBtn, decBtn, sameBtn));
        panel.Controls.Add(list);
        panel.Controls.Add(Row(new Label { Text = "目标数值", AutoSize = true, Margin = new Padding(0, 6, 6, 0) }, target, preset999Btn, preset9999Btn, presetMaxBtn));
        panel.Controls.Add(Row(applyBtn, lockBtn, pinBtn, applyAllBtn, lockAllBtn, nearbyBtn, clearLockBtn));
        panel.Controls.Add(new Label {
            Text = "已固定地址表（类 CE 底部区，新搜索不会清空 · 勾选左侧复选框即锁定）",
            AutoSize = true, MaximumSize = new Size(560, 0), Font = new Font(Font.FontFamily, 9.5f, FontStyle.Bold),
            Margin = new Padding(0, 6, 0, 2)
        });
        panel.Controls.Add(pinList);
        panel.Controls.Add(Row(pinRenameBtn, pinWriteBtn, pinRemoveBtn, pinClearBtn, saveSchemeBtn, loadSchemeBtn));
        panel.Controls.Add(status);
        Controls.Add(panel);

        long memMb = 0;
        try { memMb = game.WorkingSet64 / (1024 * 1024); } catch { }
        string procInfo = isChromium
            ? "（已识别 Electron/NW.js，自动附加主渲染进程 PID " + game.Id + " / " + memMb + " MB，已启用 V8 整数扫描）"
            : "（PID " + game.Id + " / " + memMb + " MB）";
        status.Text = attached
            ? "已成功附加到运行中的游戏" + procInfo + "！直接输入眼前看到的数字点击「首次精确搜索」。"
            : "游戏已启动" + procInfo + "。直接输入眼前看到的数字点「首次精确搜索」，或无数字血条点「未知初始值」。";
        topMostCheck.CheckedChanged += delegate { TopMost = topMostCheck.Checked; };
        helpBtn.Click += delegate {
            MessageBox.Show(this,
                "【绅士魔盒 · 通用单机内存修改器 3 步教程】\n\n" +
                "一、修改已知数字（金币 / 血量 / 精力 / 道具数）：\n" +
                "  1. 保持默认「自动识别 (整数+小数)」，不用管数据类型；\n" +
                "  2. 输入当前看到的数字（如 500）→ 点「首次精确搜索」；\n" +
                "  3. 回到游戏花钱/掉血让数字变化（如变成 450）→ 输入 450 点「再次精确筛选」；\n" +
                "  4. 剩 1~20 项时，点快捷数值（999 / 9999 / 999999）→ 点「全部修改」或「全部锁定」！\n\n" +
                "二、修改无数字血条 / 体力条：\n" +
                "  1. 满血时点「未知初始值」记录内存快照；\n" +
                "  2. 挨一下打掉血 → 点「变小 ↓」；回血 → 点「变大 ↑」；静止不动 → 点「不变 =」；\n" +
                "  3. 筛到少量项后点「全部锁定」即可锁血！\n\n" +
                "三、🔍 展开附近属性（搜 1 个值，带出整排主角属性）：\n" +
                "  选中任意已找到的结果 → 点「🔍 展开附近属性」，回到游戏攻击/放技能/花钱，变动属性自动标黄！\n\n" +
                "四、Steam / MTool 游戏提示：\n" +
                "  先正常从 Steam 或 MTool 启动游戏，再在魔盒点「⚡ 内存修改」，会自动附加到运行中的游戏！\n" +
                "  官方交流反馈 QQ 群：1124031281",
                "使用教程 · 绅士魔盒", MessageBoxButtons.OK, MessageBoxIcon.Information);
        };
        preset999Btn.Click += delegate { target.Text = "999"; };
        preset9999Btn.Click += delegate { target.Text = "9999"; };
        presetMaxBtn.Click += delegate { target.Text = "999999"; };
        firstBtn.Click += async delegate { await RunScan(CompareOp.Exact, false); };
        unknownBtn.Click += async delegate { await RunScan(CompareOp.Unknown, false); };
        nextExactBtn.Click += async delegate { await RunScan(CompareOp.Exact, true); };
        incBtn.Click += async delegate { await RunScan(CompareOp.Increased, true); };
        decBtn.Click += async delegate { await RunScan(CompareOp.Decreased, true); };
        sameBtn.Click += async delegate { await RunScan(CompareOp.Unchanged, true); };
        applyBtn.Click += delegate { ApplyTarget(false); };
        lockBtn.Click += delegate { ApplyTarget(true); };
        applyAllBtn.Click += delegate { ApplyAllTargets(false); };
        lockAllBtn.Click += delegate { ApplyAllTargets(true); };
        nearbyBtn.Click += delegate { OpenNearbyWindow(); };
        pinBtn.Click += delegate { PinSelectedSearchHit(); };
        pinRenameBtn.Click += delegate { RenameSelectedPin(); };
        pinWriteBtn.Click += delegate { WriteSelectedPin(); };
        pinRemoveBtn.Click += delegate { RemoveSelectedPin(); };
        pinClearBtn.Click += delegate {
            foreach (var e in savedEntries) numbers.RemoveLock(e.Address);
            savedEntries.Clear();
            RefreshPinList();
            RefreshList();
            UpdateButtons();
            status.Text = "已清空已固定地址表。";
        };
        pinList.ItemChecked += OnPinItemChecked;
        pinList.DoubleClick += delegate { RenameSelectedPin(); };
        saveSchemeBtn.Click += delegate { SaveScheme(); };
        loadSchemeBtn.Click += delegate { LoadScheme(); };
        wizMoneyBtn.Click += delegate {
            typeBox.SelectedIndex = 0; // Auto
            target.Text = "999999";
            current.Focus();
            status.Text = "【改金币/道具 3步走】第1步：在「当前数值」输入现在的钱/数量 → 点「首次精确搜索」；第2步：回游戏花点钱再输新数点「再次精确筛选」；第3步：点「全部修改」一键变 999999！";
        };
        wizHpBtn.Click += delegate {
            typeBox.SelectedIndex = 0; // Auto
            status.Text = "【锁血/锁体力 3步走】正在记录初始状态，请回游戏掉一次血后点「变小 ↓」，再回血点「变大 ↑」，剩少量项点「全部锁定」即可锁血！";
            var _ = RunScan(CompareOp.Unknown, false);
        };
        wizNearbyBtn.Click += delegate {
            typeBox.SelectedIndex = 0; // Auto
            if (!numbers.HasSnapshot && numbers.Hits.Count > 0) {
                OpenNearbyWindow();
            } else {
                current.Focus();
                status.Text = "【搜1个改整排】先搜出任意 1 个数值（如血量或金币），再点本按钮就会自动展开主角前后 ±128 字节全部属性，游戏中动作时变动项自动标黄！";
            }
        };
        clearLockBtn.Click += delegate {
            foreach (var l in numbers.GetLocks()) numbers.RemoveLock(l.Address);
            RefreshList();
            RefreshPinList();
            status.Text = "已清空全部数值锁定。";
            UpdateButtons();
        };
        list.SelectedIndexChanged += delegate { UpdateButtons(); };

        freezeTimer.Tick += delegate {
            numbers.TickLocks();
            pinTickCount++;
            if (pinTickCount >= 3 && savedEntries.Count > 0 && !IsDisposed) {
                pinTickCount = 0;
                UpdatePinLiveValues();
            }
        };
        freezeTimer.Start();

        FormClosing += delegate { freezeTimer.Stop(); cancel.Cancel(); };
        game.SynchronizingObject = this;
        game.Exited += delegate { freezeTimer.Stop(); if (!IsDisposed) Close(); };
        Shown += delegate { game.EnableRaisingEvents = true; if (game.HasExited) Close(); UpdateButtons(); };
    }

    ValueKind SelectedKind() {
        switch (typeBox.SelectedIndex) {
            case 0: return ValueKind.Auto;
            case 1: return ValueKind.Int32;
            case 2: return ValueKind.Float;
            case 3: return ValueKind.Double;
            case 4: return ValueKind.Int16;
            default: return ValueKind.Auto;
        }
    }

    bool TryParseNumber(string text, out double val) {
        return double.TryParse((text ?? "").Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out val)
            && !double.IsNaN(val) && !double.IsInfinity(val);
    }

    void UpdateButtons() {
        bool hasCand = numbers.HasCandidates;
        firstBtn.Enabled = unknownBtn.Enabled = current.Enabled = typeBox.Enabled = true;
        nextExactBtn.Enabled = incBtn.Enabled = decBtn.Enabled = sameBtn.Enabled = hasCand;
        bool hasRow = list.SelectedIndices.Count > 0 || (!numbers.HasSnapshot && numbers.Count == 1);
        applyBtn.Enabled = lockBtn.Enabled = pinBtn.Enabled = nearbyBtn.Enabled = hasRow && !game.HasExited;
        bool canBatch = !numbers.HasSnapshot && numbers.Count >= 1 && numbers.Count <= 20 && !game.HasExited;
        applyAllBtn.Enabled = lockAllBtn.Enabled = canBatch;
        clearLockBtn.Enabled = numbers.GetLocks().Count > 0;
        bool hasPins = savedEntries.Count > 0;
        pinRenameBtn.Enabled = pinWriteBtn.Enabled = pinRemoveBtn.Enabled = pinClearBtn.Enabled = hasPins && !game.HasExited;
    }

    void RefreshList() {
        list.BeginUpdate();
        list.Items.Clear();
        if (!numbers.HasSnapshot && numbers.Hits.Count > 0 && numbers.Hits.Count <= 50) {
            for (int i = 0; i < numbers.Hits.Count; i++) {
                var h = numbers.Hits[i];
                double live;
                string curStr = numbers.TryReadValue(h.Address, h.Kind, out live) ? live.ToString("G9", CultureInfo.InvariantCulture) : "(不可读)";
                var item = new ListViewItem("#" + (i + 1));
                item.SubItems.Add(KindLabel(h.Kind));
                item.SubItems.Add(curStr);
                item.SubItems.Add(h.LastValue.ToString("G9", CultureInfo.InvariantCulture));
                item.SubItems.Add(numbers.IsLocked(h.Address) ? "● 已锁定" : "未锁定");
                item.Tag = i;
                list.Items.Add(item);
            }
            if (list.Items.Count == 1) list.Items[0].Selected = true;
        }
        list.EndUpdate();
    }

    async Task RunScan(CompareOp op, bool refine) {
        double val = 0;
        if (op == CompareOp.Exact && !TryParseNumber(current.Text, out val)) {
            status.Text = "请输入有效的数字（支持整数和小数）。";
            return;
        }
        var kind = SelectedKind();
        bool fuzzy = fuzzyCheck.Checked && (kind == ValueKind.Auto || kind == ValueKind.Float || kind == ValueKind.Double) && Math.Abs(val - Math.Round(val)) < 1e-6;
        bool smartHp = smartHpCheck.Checked && op != CompareOp.Exact;
        firstBtn.Enabled = unknownBtn.Enabled = nextExactBtn.Enabled = incBtn.Enabled = decBtn.Enabled = sameBtn.Enabled = applyBtn.Enabled = lockBtn.Enabled = applyAllBtn.Enabled = lockAllBtn.Enabled = false;
        status.Text = op == CompareOp.Unknown ? "正在记录内存快照…" : "搜索中…";
        try {
            await Task.Run(() => numbers.Scan(kind, op, val, refine, fuzzy, cancel.Token, smartHp));
            RefreshList();
            if (numbers.HasSnapshot) {
                status.Text = "已记录初始快照。请回到游戏改变血量/体力/数值，再点击「变小 ↓」「变大 ↑」或「不变 =」。";
            } else if (numbers.Count == 0) {
                status.Text = "未找到匹配值。请核对数字或重新搜索。";
            } else if (numbers.Count == 1) {
                status.Text = "已定位到唯一结果！点击上方快捷数值（999/9999/999999）再点「修改选中」或「锁定/解锁」。";
            } else if (numbers.Count <= 20) {
                status.Text = "剩余 " + numbers.Count + " 项！可直接点「全部修改」或「全部锁定」（适合 Unity 多副本数值），也可继续筛选。";
            } else if (numbers.Count <= 50) {
                status.Text = "剩余 " + numbers.Count + " 项，已列在列表中。建议再改变一次数值筛选到 20 项以内后一键修改。";
            } else {
                status.Text = "匹配 " + numbers.Count + " 项。请回游戏改变一次该数值，再输入新数字点「再次精确筛选」。";
            }
        } catch (Exception e) {
            if (!IsDisposed) status.Text = e.Message;
        }
        if (!IsDisposed) UpdateButtons();
    }

    void ApplyTarget(bool toggleLock) {
        int idx = list.SelectedIndices.Count > 0 ? list.SelectedIndices[0] : (numbers.Count == 1 ? 0 : -1);
        if (idx < 0 || idx >= numbers.Hits.Count) {
            status.Text = "请先在列表中选中一个条目。";
            return;
        }
        var hit = numbers.Hits[idx];
        long addr = hit.Address;
        if (toggleLock && numbers.IsLocked(addr)) {
            numbers.RemoveLock(addr);
            RefreshList();
            status.Text = "已取消第 #" + (idx + 1) + " 项的锁定。";
            UpdateButtons();
            return;
        }
        double val;
        if (!TryParseNumber(target.Text, out val)) {
            status.Text = "请先输入目标数值（或点 999 / 9999 / 999999 快捷按钮）。";
            return;
        }
        try {
            if (toggleLock) {
                numbers.SetLock(addr, hit.Kind, val, "#" + (idx + 1));
                PinAddress(addr, hit.Kind, "锁定项" + (savedEntries.Count + 1));
                status.Text = "已锁定第 #" + (idx + 1) + " 项（" + KindLabel(hit.Kind) + "）为 " + val + "，并已固定到下方地址表！";
            } else {
                numbers.WriteHit(idx, val);
                status.Text = "已写入 " + val + " 并回读成功，请回到游戏确认。";
            }
            RefreshList();
        } catch (Exception e) {
            status.Text = e.Message;
        }
        UpdateButtons();
    }

    void ApplyAllTargets(bool lockAll) {
        if (numbers.HasSnapshot || numbers.Hits.Count == 0 || numbers.Hits.Count > 20) {
            status.Text = "请先筛选到 1~20 项以内再使用批量修改。";
            return;
        }
        double val;
        if (!TryParseNumber(target.Text, out val)) {
            status.Text = "请先输入目标数值（或点 999 / 9999 / 999999 快捷按钮）。";
            return;
        }
        int okCount = 0;
        for (int i = 0; i < numbers.Hits.Count; i++) {
            var hit = numbers.Hits[i];
            try {
                if (lockAll) {
                    numbers.SetLock(hit.Address, hit.Kind, val, "#" + (i + 1));
                    PinAddress(hit.Address, hit.Kind, "锁定项" + (savedEntries.Count + 1));
                } else numbers.WriteHit(i, val);
                okCount++;
            } catch { }
        }
        RefreshList();
        status.Text = lockAll
            ? "已批量锁定 " + okCount + " / " + numbers.Hits.Count + " 项为 " + val + "！"
            : "已批量修改 " + okCount + " / " + numbers.Hits.Count + " 项为 " + val + "，请回游戏确认！";
        UpdateButtons();
    }

    void OpenNearbyWindow() {
        int idx = list.SelectedIndices.Count > 0 ? list.SelectedIndices[0] : (numbers.Count == 1 ? 0 : -1);
        if (idx < 0 || idx >= numbers.Hits.Count) {
            status.Text = "请先在列表中选中一个已找到的数值，再展开附近属性。";
            return;
        }
        var hit = numbers.Hits[idx];
        var win = new NearbyWindow(game, numbers, hit.Address, hit.Kind, TopMost);
        win.Show(this);
        status.Text = "已展开第 #" + (idx + 1) + " 项前后 ±128 字节的附近属性！回到游戏动作/消费即可看到变动项自动高亮。";
    }

    sealed class SchemeItem {
        public string Label { get; set; }
        public long Address { get; set; }
        public int Kind { get; set; }
        public double Value { get; set; }
        public bool Locked { get; set; }
    }

    sealed class SchemeFile {
        public string App { get; set; }
        public string Process { get; set; }
        public string SavedAt { get; set; }
        public List<SchemeItem> Items { get; set; }
    }

    void PinAddress(long addr, ValueKind k, string defaultLabel) {
        if (savedEntries.Exists(e => e.Address == addr)) return;
        savedEntries.Add(new SavedEntry { Address = addr, Kind = k, Label = defaultLabel });
        RefreshPinList();
    }

    string PromptLabel(string title, string initial) {
        using (var f = new Form {
            Text = title, Width = 340, Height = 148, StartPosition = FormStartPosition.CenterParent,
            FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false,
            Font = Font, BackColor = BackColor, ForeColor = ForeColor
        }) {
            var tb = new TextBox { Text = initial, Left = 16, Top = 18, Width = 292 };
            var ok = new Button { Text = "确定", Left = 148, Top = 62, Width = 76, DialogResult = DialogResult.OK };
            var cn = new Button { Text = "取消", Left = 232, Top = 62, Width = 76, DialogResult = DialogResult.Cancel };
            f.Controls.AddRange(new Control[] { tb, ok, cn });
            f.AcceptButton = ok; f.CancelButton = cn;
            return f.ShowDialog(this) == DialogResult.OK ? (tb.Text ?? "").Trim() : null;
        }
    }

    void PinSelectedSearchHit() {
        int idx = list.SelectedIndices.Count > 0 ? list.SelectedIndices[0] : (numbers.Count == 1 ? 0 : -1);
        if (idx < 0 || idx >= numbers.Hits.Count) {
            status.Text = "请先在上方搜索结果中选中一项，再点「↓ 加入地址表」。";
            return;
        }
        var hit = numbers.Hits[idx];
        if (savedEntries.Exists(e => e.Address == hit.Address)) {
            status.Text = "该地址已经在下方地址表里了。";
            return;
        }
        string defName = "项目" + (savedEntries.Count + 1);
        string name = PromptLabel("给固定地址起个备注（如：金币 / 血量）", defName);
        if (name == null) return;
        if (name.Length == 0) name = defName;
        PinAddress(hit.Address, hit.Kind, name);
        UpdateButtons();
        status.Text = "已将「" + name + "」加入下方已固定地址表！现在可以安心进行新搜索了。";
    }

    void RefreshPinList() {
        updatingPinChecks = true;
        pinList.BeginUpdate();
        pinList.Items.Clear();
        for (int i = 0; i < savedEntries.Count; i++) {
            var e = savedEntries[i];
            double live;
            string curStr = numbers.TryReadValue(e.Address, e.Kind, out live) ? live.ToString("G9", CultureInfo.InvariantCulture) : "(不可读)";
            var item = new ListViewItem("");
            item.Checked = numbers.IsLocked(e.Address);
            item.SubItems.Add(e.Label ?? "");
            item.SubItems.Add("0x" + e.Address.ToString("X"));
            item.SubItems.Add(KindLabel(e.Kind));
            item.SubItems.Add(curStr);
            item.Tag = i;
            pinList.Items.Add(item);
        }
        pinList.EndUpdate();
        updatingPinChecks = false;
    }

    void UpdatePinLiveValues() {
        for (int i = 0; i < pinList.Items.Count && i < savedEntries.Count; i++) {
            var e = savedEntries[i];
            double live;
            string curStr = numbers.TryReadValue(e.Address, e.Kind, out live) ? live.ToString("G9", CultureInfo.InvariantCulture) : "(不可读)";
            if (pinList.Items[i].SubItems[4].Text != curStr) pinList.Items[i].SubItems[4].Text = curStr;
        }
    }

    void OnPinItemChecked(object sender, ItemCheckedEventArgs args) {
        if (updatingPinChecks) return;
        if (!(args.Item.Tag is int)) return;
        int idx = (int)args.Item.Tag;
        if (idx < 0 || idx >= savedEntries.Count) return;
        var e = savedEntries[idx];
        if (!args.Item.Checked) {
            numbers.RemoveLock(e.Address);
            status.Text = "已取消锁定「" + e.Label + "」。";
        } else {
            double val;
            if (!TryParseNumber(target.Text, out val)) {
                if (!numbers.TryReadValue(e.Address, e.Kind, out val)) {
                    updatingPinChecks = true; args.Item.Checked = false; updatingPinChecks = false;
                    status.Text = "当前地址不可读，无法锁定。";
                    return;
                }
            }
            try {
                numbers.SetLock(e.Address, e.Kind, val, e.Label);
                status.Text = "已锁定「" + e.Label + "」为 " + val + "！";
            } catch (Exception ex) {
                updatingPinChecks = true; args.Item.Checked = false; updatingPinChecks = false;
                status.Text = ex.Message;
            }
        }
        RefreshList();
        UpdateButtons();
    }

    void RenameSelectedPin() {
        if (pinList.SelectedIndices.Count == 0) { status.Text = "请先在下方地址表中选中一行。"; return; }
        int idx = pinList.SelectedIndices[0];
        var e = savedEntries[idx];
        string name = PromptLabel("修改备注", e.Label ?? "");
        if (name == null || name.Length == 0) return;
        e.Label = name;
        RefreshPinList();
        status.Text = "备注已更新为「" + name + "」。";
    }

    void WriteSelectedPin() {
        if (pinList.SelectedIndices.Count == 0) { status.Text = "请先在下方地址表中选中一行。"; return; }
        double val;
        if (!TryParseNumber(target.Text, out val)) { status.Text = "请先在「目标数值」填入要写入的数字（或点 999 / 9999 / 999999）。"; return; }
        int idx = pinList.SelectedIndices[0];
        var e = savedEntries[idx];
        try {
            numbers.WriteAddress(e.Address, e.Kind, val, false, 0);
            if (numbers.IsLocked(e.Address)) numbers.SetLock(e.Address, e.Kind, val, e.Label);
            UpdatePinLiveValues();
            RefreshList();
            status.Text = "已将「" + e.Label + "」修改为 " + val + "！";
        } catch (Exception ex) { status.Text = ex.Message; }
    }

    void RemoveSelectedPin() {
        if (pinList.SelectedIndices.Count == 0) { status.Text = "请先在下方地址表中选中一行。"; return; }
        int idx = pinList.SelectedIndices[0];
        var e = savedEntries[idx];
        numbers.RemoveLock(e.Address);
        savedEntries.RemoveAt(idx);
        RefreshPinList();
        RefreshList();
        UpdateButtons();
        status.Text = "已从地址表移除「" + e.Label + "」。";
    }

    void SaveScheme() {
        var locks = numbers.GetLocks();
        var items = new List<SchemeItem>();
        var added = new HashSet<long>();
        foreach (var e in savedEntries) {
            double v = 0;
            bool isLocked = numbers.IsLocked(e.Address);
            if (isLocked) {
                var lk = locks.Find(x => x.Address == e.Address);
                v = lk != null ? lk.Value : 0;
            } else {
                numbers.TryReadValue(e.Address, e.Kind, out v);
            }
            items.Add(new SchemeItem { Label = e.Label ?? "固定项", Address = e.Address, Kind = (int)e.Kind, Value = v, Locked = isLocked });
            added.Add(e.Address);
        }
        foreach (var l in locks) {
            if (added.Contains(l.Address)) continue;
            items.Add(new SchemeItem { Label = l.Label ?? "锁定项", Address = l.Address, Kind = (int)l.Kind, Value = l.Value, Locked = true });
            added.Add(l.Address);
        }
        if (!numbers.HasSnapshot && numbers.Hits.Count <= 50) {
            for (int i = 0; i < numbers.Hits.Count; i++) {
                var h = numbers.Hits[i];
                if (added.Contains(h.Address)) continue;
                items.Add(new SchemeItem { Label = "#" + (i + 1), Address = h.Address, Kind = (int)h.Kind, Value = h.LastValue, Locked = false });
            }
        }
        if (items.Count == 0) {
            status.Text = "请先加入地址表或添加锁定项，再保存方案。";
            return;
        }
        using (var dlg = new SaveFileDialog { Filter = "AGY 内存方案 (*.agymem.json)|*.agymem.json", FileName = game.ProcessName + ".agymem.json" }) {
            if (dlg.ShowDialog(this) != DialogResult.OK) return;
            try {
                var payload = new SchemeFile { App = "AGYBox-3.4", Process = game.ProcessName, SavedAt = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"), Items = items };
                File.WriteAllText(dlg.FileName, new JavaScriptSerializer().Serialize(payload), Encoding.UTF8);
                status.Text = "已保存 " + items.Count + " 项地址表方案：" + Path.GetFileName(dlg.FileName);
            } catch (Exception e) { status.Text = "保存方案失败：" + e.Message; }
        }
    }

    void LoadScheme() {
        using (var dlg = new OpenFileDialog { Filter = "AGY 内存方案 (*.agymem.json;*.json)|*.agymem.json;*.json" }) {
            if (dlg.ShowDialog(this) != DialogResult.OK) return;
            try {
                var data = new JavaScriptSerializer().Deserialize<SchemeFile>(File.ReadAllText(dlg.FileName, Encoding.UTF8));
                if (data == null || data.Items == null || data.Items.Count == 0) {
                    status.Text = "方案文件为空或格式不正确。";
                    return;
                }
                var loaded = new List<HitItem>();
                int lockCount = 0;
                foreach (var it in data.Items) {
                    var k = (ValueKind)it.Kind;
                    double live;
                    if (!numbers.TryReadValue(it.Address, k, out live)) continue;
                    loaded.Add(new HitItem { Address = it.Address, Kind = k, LastValue = live });
                    PinAddress(it.Address, k, string.IsNullOrEmpty(it.Label) ? "方案项" : it.Label);
                    if (it.Locked) {
                        try { numbers.SetLock(it.Address, k, it.Value, it.Label ?? "方案项"); lockCount++; } catch { }
                    }
                }
                numbers.ReplaceHits(loaded);
                RefreshList();
                RefreshPinList();
                UpdateButtons();
                status.Text = loaded.Count > 0
                    ? "已加载 " + loaded.Count + " 项到地址表（自动恢复锁定 " + lockCount + " 项）！"
                    : "方案中的地址在当前进程中不可读（重启游戏后动态地址可能已改变，请重新搜索）。";
            } catch (Exception e) { status.Text = "加载方案失败：" + e.Message; }
        }
    }

    static string ShortHash(string text) {
        using (var sha = SHA256.Create()) {
            var bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(text.ToLowerInvariant()));
            return BitConverter.ToString(bytes, 0, 8).Replace("-", "");
        }
    }

    static bool IsChromiumGame(string dir) {
        try {
            return File.Exists(Path.Combine(dir, "LICENSE.electron.txt"))
                || File.Exists(Path.Combine(dir, "chrome_100_percent.pak"))
                || File.Exists(Path.Combine(dir, "nw.dll"))
                || File.Exists(Path.Combine(dir, "resources", "app.asar"));
        } catch { return false; }
    }

    static Process FindRunningGame(string exe, string dir) {
        var names = new List<string> { Path.GetFileNameWithoutExtension(exe) };
        if (File.Exists(Path.Combine(dir, "MTool_Game.exe"))) names.Add("MTool_Game");
        Process best = null;
        long bestMem = -1;
        foreach (var name in names) {
            try {
                var procs = Process.GetProcessesByName(name);
                foreach (var p in procs) {
                    try {
                        if (p.HasExited) { p.Dispose(); continue; }
                        var _ = p.Handle;
                        long mem = p.WorkingSet64;
                        if (mem > bestMem) {
                            if (best != null) { try { best.Dispose(); } catch { } }
                            best = p;
                            bestMem = mem;
                        } else {
                            p.Dispose();
                        }
                    } catch {
                        try { p.Dispose(); } catch { }
                    }
                }
            } catch { }
        }
        return best;
    }

    [STAThread] static void Main(string[] args) {
        Application.EnableVisualStyles();
        try {
            bool attachOnly = false;
            string rawExe = null;
            if (args.Length == 1) {
                rawExe = args[0];
            } else if (args.Length == 2 && string.Equals(args[0], "--attach", StringComparison.OrdinalIgnoreCase)) {
                attachOnly = true;
                rawExe = args[1];
            } else {
                return;
            }
            if (!Path.IsPathRooted(rawExe) || !rawExe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) return;
            string exe = Path.GetFullPath(rawExe);
            string dir = Path.GetDirectoryName(exe);
            if (!File.Exists(exe)) return;
            bool isChromium = IsChromiumGame(dir);
            bool created;
            using (var gate = new Mutex(true, "Local\\AGY-Num-" + ShortHash(exe), out created)) {
                if (!created) {
                    MessageBox.Show("该游戏的数值搜索窗口已打开。"); return;
                }
                var running = FindRunningGame(exe, dir);
                if (running != null) {
                    using (running) {
                        Application.Run(new NumberWindow(running, true, isChromium));
                    }
                    return;
                }
                if (attachOnly) {
                    MessageBox.Show("未检测到正在运行的游戏进程。\n请先启动游戏（或通过 MTool 启动游戏），再点击「附加到运行中游戏」。", "绅士魔盒");
                    return;
                }
                using (var child = Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = dir })) {
                    if (isChromium) {
                        for (int i = 0; i < 10; i++) {
                            Thread.Sleep(500);
                            var best = FindRunningGame(exe, dir);
                            if (best != null && best.Id != child.Id && best.WorkingSet64 > 120L * 1024 * 1024) {
                                using (best) {
                                    Application.Run(new NumberWindow(best, true, true));
                                }
                                return;
                            }
                            if (best != null) best.Dispose();
                        }
                    }
                    Application.Run(new NumberWindow(child, false, isChromium));
                }
            }
        } catch (Exception e) { MessageBox.Show(e.Message, "绅士魔盒"); }
    }
}

sealed class NearbyWindow : Form {
    const int HalfRange = 128;
    const int SlotCount = (HalfRange * 2) / 4 + 1;
    readonly Process game;
    readonly GameNumbers numbers;
    readonly long baseAddr;
    readonly ValueKind baseKind;
    readonly CheckBox smartFilter = new CheckBox { Text = "只看像属性的数值", AutoSize = true, Checked = true };
    readonly CheckBox changedOnly = new CheckBox { Text = "只看变动过的项", AutoSize = true, Checked = false };
    readonly CheckBox topMostCheck = new CheckBox { Text = "窗口置顶", AutoSize = true, Checked = false };
    readonly Button resetBtn = MakeSmall("重置变动标记");
    readonly Button nearbyHelpBtn = MakeSmall("? 怎么用");
    readonly TextBox valBox = new TextBox { Width = 120, Font = new Font("Microsoft YaHei", 10.5f) };
    readonly Button p999 = MakeSmall("999");
    readonly Button p9999 = MakeSmall("9999");
    readonly Button pMax = MakeSmall("999999");
    readonly Button writeBtn = MakeBtn("修改选中");
    readonly Button lockBtn = MakeBtn("锁定/解锁");
    readonly ListView list = new ListView { View = View.Details, FullRowSelect = true, GridLines = true, Width = 600, Height = 290 };
    readonly Label status = new Label { AutoSize = true, MaximumSize = new Size(600, 0) };
    readonly System.Windows.Forms.Timer pollTimer = new System.Windows.Forms.Timer { Interval = 300 };

    sealed class SlotState {
        public int Delta;
        public long Address;
        public ValueKind Kind;
        public double InitialVal;
        public double CurrentVal;
        public bool Changed;
        public bool Plausible;
    }
    readonly List<SlotState> slots = new List<SlotState>();
    bool initialized;

    static Button MakeBtn(string label) {
        return new Button { Text = label, AutoSize = true, FlatStyle = FlatStyle.Flat, Padding = new Padding(8, 2, 8, 2), BackColor = Color.FromArgb(32, 80, 70), ForeColor = Color.White };
    }
    static Button MakeSmall(string label) {
        return new Button { Text = label, AutoSize = true, FlatStyle = FlatStyle.Flat, Padding = new Padding(6, 1, 6, 1), BackColor = Color.FromArgb(232, 238, 232), ForeColor = Color.FromArgb(23, 68, 60) };
    }
    static FlowLayoutPanel MakeRow(params Control[] controls) {
        var row = new FlowLayoutPanel { AutoSize = true, WrapContents = true, MaximumSize = new Size(620, 0), Margin = new Padding(0, 4, 0, 4) };
        row.Controls.AddRange(controls);
        return row;
    }

    static bool IsPlausibleInt(int v) { return v >= 0 && v <= 9999999; }
    static bool IsPlausibleFloat(float f) {
        if (float.IsNaN(f) || float.IsInfinity(f)) return false;
        float a = Math.Abs(f);
        return a >= 0.01f && f >= -10000f && f <= 10000000f;
    }

    static void DecodeSlot(byte[] buf, int offset, bool isBase, ValueKind baseKind, out ValueKind kind, out double val, out bool plausible) {
        int iv = BitConverter.ToInt32(buf, offset);
        float fv = BitConverter.ToSingle(buf, offset);
        if (isBase) {
            kind = baseKind == ValueKind.Double ? ValueKind.Float : baseKind;
            val = kind == ValueKind.Float ? (double)fv : (kind == ValueKind.Int16 ? BitConverter.ToInt16(buf, offset) : (double)iv);
            plausible = true;
            return;
        }
        bool okI = IsPlausibleInt(iv);
        bool okF = IsPlausibleFloat(fv);
        if (okF && (!okI || iv == 0)) {
            kind = ValueKind.Float;
            val = Math.Round(fv, 3);
            plausible = true;
        } else if (okI && iv != 0) {
            kind = ValueKind.Int32;
            val = iv;
            plausible = true;
        } else if (iv == 0) {
            kind = baseKind == ValueKind.Float ? ValueKind.Float : ValueKind.Int32;
            val = 0;
            plausible = false;
        } else {
            kind = ValueKind.Int32;
            val = iv;
            plausible = false;
        }
    }

    public NearbyWindow(Process proc, GameNumbers num, long centerAddress, ValueKind centerKind, bool initialTopMost) {
        game = proc;
        numbers = num;
        baseAddr = centerAddress;
        baseKind = centerKind;

        Text = "绅士魔盒 · 主角附近属性实时探测（±128 字节）";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterParent;
        AutoSize = true; AutoSizeMode = AutoSizeMode.GrowAndShrink;
        MaximizeBox = false;
        Font = new Font("Microsoft YaHei", 9.5f);
        BackColor = Color.FromArgb(249, 248, 241); ForeColor = Color.FromArgb(23, 68, 60);
        TopMost = initialTopMost;
        topMostCheck.Checked = initialTopMost;

        list.Columns.Add("偏移", 68);
        list.Columns.Add("类型", 56);
        list.Columns.Add("实时数值", 128);
        list.Columns.Add("初始数值", 120);
        list.Columns.Add("状态 / 提示", 206);

        var panel = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false, Padding = new Padding(16) };
        panel.Controls.Add(new Label {
            Text = "主角附近属性探测（自动识别血量 / 蓝量 / 体力 / 攻击 / 防御 / 金币）",
            AutoSize = true, MaximumSize = new Size(600, 0), Font = new Font(Font.FontFamily, 11.5f, FontStyle.Bold)
        });
        panel.Controls.Add(new Label {
            AutoSize = true, MaximumSize = new Size(600, 0),
            Text = "回到游戏里攻击、掉血、放技能或花钱，发生变动的属性会自动标黄！勾选「只看变动过的项」就能一眼认出每条属性并直接修改或锁定。"
        });
        panel.Controls.Add(MakeRow(smartFilter, changedOnly, topMostCheck, resetBtn, nearbyHelpBtn));
        panel.Controls.Add(list);
        panel.Controls.Add(MakeRow(new Label { Text = "目标数值", AutoSize = true, Margin = new Padding(0, 6, 6, 0) }, valBox, p999, p9999, pMax, writeBtn, lockBtn));
        panel.Controls.Add(status);
        Controls.Add(panel);

        topMostCheck.CheckedChanged += delegate { TopMost = topMostCheck.Checked; };
        nearbyHelpBtn.Click += delegate {
            MessageBox.Show(this,
                "【🔍 主角附近属性探测 使用教程】\n\n" +
                "为什么好用？\n" +
                "绝大多数游戏（Unity / 虚幻 / WolfRPG / ACT）都会把主角的血量、最大血量、蓝量、体力、攻击、防御、金币挨着存在同一块内存里。\n\n" +
                "使用步骤：\n" +
                "  1. 保持本窗口打开（可勾选「窗口置顶」方便边玩边看）；\n" +
                "  2. 回到游戏里做一次动作（比如挥刀耗体力、放技能耗蓝、买东西花钱、挨打掉血）；\n" +
                "  3. 窗口里发生变动的属性行会自动标黄显示「⚡ 数值已变动！」；\n" +
                "  4. 勾选「只看变动过的项」就能一眼认出哪一行是目标属性；\n" +
                "  5. 选中该行 → 点 999 / 9999 / 999999 → 点「修改选中」或「🔒 锁定/解锁」！",
                "使用教程 · 主角附近属性探测", MessageBoxButtons.OK, MessageBoxIcon.Information);
        };
        smartFilter.CheckedChanged += delegate { RenderList(); };
        changedOnly.CheckedChanged += delegate { RenderList(); };
        resetBtn.Click += delegate {
            foreach (var s in slots) { s.InitialVal = s.CurrentVal; s.Changed = false; }
            RenderList();
            status.Text = "已重置变动标记。回到游戏触发一次数值变化，变动项会立刻高亮。";
        };
        p999.Click += delegate { valBox.Text = "999"; };
        p9999.Click += delegate { valBox.Text = "9999"; };
        pMax.Click += delegate { valBox.Text = "999999"; };
        writeBtn.Click += delegate { ApplySelected(false); };
        lockBtn.Click += delegate { ApplySelected(true); };

        PollOnce();
        pollTimer.Tick += delegate {
            if (game.HasExited) { pollTimer.Stop(); Close(); return; }
            PollOnce();
        };
        pollTimer.Start();
        FormClosing += delegate { pollTimer.Stop(); };
    }

    void PollOnce() {
        long start = baseAddr - HalfRange;
        if (start < 0) start = 0;
        var buf = new byte[SlotCount * 4];
        if (!numbers.TryReadBytes(start, buf)) {
            // Fallback: read slot by slot if near page boundary
            for (int i = 0; i < SlotCount; i++) {
                var one = new byte[4];
                if (numbers.TryReadBytes(start + i * 4, one)) Buffer.BlockCopy(one, 0, buf, i * 4, 4);
            }
        }
        bool anyChange = !initialized;
        for (int i = 0; i < SlotCount; i++) {
            long addr = start + i * 4;
            int delta = (int)(addr - baseAddr);
            ValueKind k; double v; bool pl;
            DecodeSlot(buf, i * 4, delta == 0, baseKind, out k, out v, out pl);
            if (!initialized) {
                slots.Add(new SlotState { Delta = delta, Address = addr, Kind = k, InitialVal = v, CurrentVal = v, Changed = false, Plausible = pl });
            } else {
                var s = slots[i];
                if (Math.Abs(v - s.CurrentVal) > 1e-4 || s.Kind != k) {
                    s.Kind = k;
                    s.CurrentVal = v;
                    if (Math.Abs(v - s.InitialVal) > 1e-4) { s.Changed = true; s.Plausible = true; }
                    anyChange = true;
                }
            }
        }
        initialized = true;
        if (anyChange) RenderList();
    }

    void RenderList() {
        long selectedAddr = list.SelectedItems.Count > 0 ? ((SlotState)list.SelectedItems[0].Tag).Address : -1;
        list.BeginUpdate();
        list.Items.Clear();
        int shown = 0, changedCount = 0;
        foreach (var s in slots) {
            if (s.Changed) changedCount++;
            if (changedOnly.Checked && !s.Changed && s.Delta != 0) continue;
            if (smartFilter.Checked && !s.Plausible && !s.Changed && s.Delta != 0) continue;
            string offStr = s.Delta == 0 ? "★ +0" : (s.Delta > 0 ? "+" + s.Delta : s.Delta.ToString());
            string kStr = s.Kind == ValueKind.Float ? "小数" : (s.Kind == ValueKind.Int16 ? "16位" : "整数");
            string curStr = s.CurrentVal.ToString("G9", CultureInfo.InvariantCulture);
            string initStr = s.InitialVal.ToString("G9", CultureInfo.InvariantCulture);
            bool locked = numbers.IsLocked(s.Address);
            string note = locked ? "● 已锁定" : (s.Delta == 0 ? "当前基准项" : (s.Changed ? "★ 数值已变动！" : "相邻字段"));
            var item = new ListViewItem(offStr);
            item.SubItems.Add(kStr);
            item.SubItems.Add(curStr);
            item.SubItems.Add(initStr);
            item.SubItems.Add(note);
            item.Tag = s;
            if (s.Changed) item.BackColor = Color.FromArgb(255, 246, 200);
            else if (s.Delta == 0) item.BackColor = Color.FromArgb(228, 244, 236);
            if (s.Address == selectedAddr) item.Selected = true;
            list.Items.Add(item);
            shown++;
        }
        list.EndUpdate();
        status.Text = "实时监测中（每 0.3 秒刷新）：显示 " + shown + " 项附近属性，其中 " + changedCount + " 项发生过变动。";
    }

    void ApplySelected(bool toggleLock) {
        if (list.SelectedItems.Count == 0) {
            status.Text = "请先在列表中点击选中一行属性。";
            return;
        }
        var s = (SlotState)list.SelectedItems[0].Tag;
        if (toggleLock && numbers.IsLocked(s.Address)) {
            numbers.RemoveLock(s.Address);
            RenderList();
            status.Text = "已取消偏移 " + s.Delta + " 的锁定。";
            return;
        }
        double val;
        if (!double.TryParse((valBox.Text ?? "").Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out val) || double.IsNaN(val) || double.IsInfinity(val)) {
            status.Text = "请先输入目标数值（或点 999 / 9999 / 999999）。";
            return;
        }
        try {
            if (toggleLock) {
                numbers.SetLock(s.Address, s.Kind, val, "nearby" + s.Delta);
                status.Text = "已锁定偏移 " + (s.Delta >= 0 ? "+" : "") + s.Delta + " 为 " + val + "！";
            } else {
                numbers.WriteAddress(s.Address, s.Kind, val, false, 0);
                s.CurrentVal = val;
                status.Text = "已将偏移 " + (s.Delta >= 0 ? "+" : "") + s.Delta + " 修改为 " + val + "，请回游戏确认！";
            }
            RenderList();
        } catch (Exception e) {
            status.Text = e.Message;
        }
    }
}
