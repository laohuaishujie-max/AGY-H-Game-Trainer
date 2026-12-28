# 绅士魔盒 · AGY Box（开源社区版）

免费开源、无广告零捆绑的多引擎离线单机游戏管理与辅助工具，支持 Windows x64 本机运行。打开即可使用，无需账号、设备码或激活码。游戏目录和每款游戏的设置均保存在自己的电脑上。

> **免责声明**：本工具仅供个人本地离线单机体验与编程学习交流使用，不支持任何联机游戏、反作弊绕过或付费校验修改；不分发任何游戏本体或第三方版权资源。

## 绅士魔盒 AGY Box 3.4 · Windows x64 + Android 伴侣版

**[下载 3.4 安装包（GitHub）](https://github.com/laohuaishujie-max/AGY-H-Game-Trainer/releases/download/v3.4.0/AGY-Box-3.4-Setup.exe)** · [查看更新和校验值](https://github.com/laohuaishujie-max/AGY-H-Game-Trainer/releases/tag/v3.4.0) · [安卓手机版仓库（AGYBox-Mobile）](https://github.com/laohuaishujie-max/AGYBox-Mobile) · [百度网盘分流（提取码 7777）](https://pan.baidu.com/s/1kvhUlzzpmirO5OKEb6a5_A?pwd=7777)

直接双击安装包即可安装或覆盖升级，**安装器支持自由选择 D 盘等任意安装盘符**，并自动关闭清理旧版本、100% 保留你的游戏库与设置。内置 Node.js；如本机缺少 Microsoft Edge WebView2 运行时，安装器与桌面端会自动中文提示并一键打开微软官方下载页。安装包未做数字签名。

### 3.3 → 3.4 核心更新亮点
- **Electron 明文存档与物品数量直改（`save.json`）**：自动读取 `resources\app.asar` 内的 `package.json`，精准定位 `%APPDATA%` 下对应的明文 JSON 存档；支持搜索修改核心属性及仓库 / 背包物品 **`count` 数量**，保存前自动检查游戏关闭、生成 `.agy.bak` 备份并刷新 `_saveMeta.updatedAt` 防回滚。
- **通用内存调试大升级（类 CE 五列固定地址表）**：
  - 底部新增类 Cheat Engine 五列 **「已固定地址表」**（锁定 / 备注 / 地址 / 类型 / 当前值），勾选即实时锁定、双击改备注、开新搜索不清空，并支持保存/加载 **`.agymem.json` 方案**；
  - 默认开启 **`1~10000` 血条智能过滤**（针对无数字 UI 血条）；
  - 多进程程序自动附加内存最大的主渲染进程并支持 **V8 Smi** 整数扫描，状态栏显示 `PID / MB`。
- **拖拽稳定性 & 全新卡片式界面排版**：
  - 移除 `pickFolder()` 中易被安全软件误拦的临时编译步骤，修复 `System.IO.IOException` 弹窗报错；
  - 使用教程与工具栏全面重构为清爽圆角卡片，将 `ENOENT` / `ENOTDIR` 等英文路径报错翻译为友好中文；
  - 完整保留 `Game_Chronus` 时钟拦截（`F4` 冻结/恢复，老用户升级后请重新点一次「挂载桥接」并重启游戏）。
- **独立安卓手机版上线（免 Root）**：开源仓库 [AGYBox-Mobile](https://github.com/laohuaishujie-max/AGYBox-Mobile)，纯本地离线改档（JSON / `.rpgsave` / `.rmmzsave`）+ 可拖动 AGY 悬浮球与本地桥接服务；桌面端教程已内置「安卓手机版」详细指引。
- **Unity DX12 切后台提示**：部分 Unity DX12 游戏切去修改器若出现「未响应」白屏，先在游戏内切换全屏/无边框或给 `.exe` 加启动参数 `-force-d3d11` 即可解决。

### 3.1 → 3.3 已有亮点
- **拖拽直加游戏 / `.exe` / 掌机 ROM**：把游戏文件夹、主程序 `.exe` 或 `.nds / .iso / .cso / .gba` 拖进魔盒窗口任意位置即可批量添加；修复拖入 `.exe` 报 `ENOTDIR` 的问题。
- **Electron 明文存档直改（`save.json`）**：自动读取 `resources\app.asar` 内的 `package.json`，精准定位 `%APPDATA%` 下对应的明文 JSON 存档（已实测 Dead Extraction 1.6.0，识别 142 项 / 核心 41 项）；支持 **★ 智能精选** / 全部属性 / 搜索，保存前自动检查游戏关闭、备份 `.agy.bak` 并刷新 `_saveMeta.updatedAt` 防回滚。
- **RPG Maker `F1–F4` 快捷键 & `Chronus.js` 真正时间锁定**：游戏内直接按 `F1` 无敌 / `F2` 一击必杀 / `F3` 全队满血满蓝 / `F4` 冻结或恢复时间；桥接新增 **`Game_Chronus` 钩子**，彻底解决《冬日狂想曲》等插件游戏切图走表问题（升级后请重新点一次「挂载桥接」并重启游戏）。
- **新增 6 大引擎识别 + 老 Unity 兼容**：新增 **KrKr / TyranoScript / Godot / GameMaker / RPG Developer Bakin / Electron** 自动识别，并修复无独立 `UnityPlayer.dll` 的老版本 **Unity 4/5.x Mono** 识别。
- **通用内存工具升级（类 CE 底部地址表 + V8 整数）**：
  - 针对 Electron / NW.js 自动附加内存最大的主渲染进程并启用 **V8 整数（Smi）** 扫描，状态栏显示 `PID / MB`；
  - 支持「自动识别 (整数+小数)」、一键 `999 / 9999 / 999999` 批量修改与全部锁定、无数字血条搜索、**「展开附近属性（±128 字节）」** 变动实时标黄；
  - 支持 **`.agymem.json` 方案保存/加载**（并已在最新本地构建加入 CE 式底部「已固定地址表」）。
- **软件内图文更新弹窗 + 自定义安装盘 + 全界面详细教程**：升级新版首次打开自动弹出一次「本次更新了什么」图文卡片；主界面、每个引擎面板、内存工具及 `使用教程.txt` 均内置详细操作指引，并新增 **「🩺 体检报告」**、**「📂 打开存档位置」** 与 **「📥 导入/替换存档（自动备份原档）」**。
- **国内多通道更新提醒**：同时提供 **百度网盘分流（提取码 7777）**、**国内镜像加速直链** 与 **GitHub 原链**，桌面端自动调用系统浏览器下载。
- **WebView2 缺失中文自动引导**：缺少微软运行环境时不再弹英文报错，点「是」直达微软官方下载页（约 1.7 MB）。

### 已有核心能力（3.0）
- **RPG Maker MV / MZ 实时修改 + 内置 MTool 翻译加载**：自动识别游戏目录及子目录下的 `ManualTransFile.json` / `翻译文件.json`，挂载桥接后免开 MTool 实时汉化；支持一键回想候选开关解锁、地图传送与全参数调整。
- **RPG Maker VX Ace / VX / XP 离线存档修改**：纯 JS 解析 Ruby Marshal 二进制存档（`.rvdata2` / `.rvdata` / `.rxdata`），直接修改金币、角色与变量并自动备份。
- **Unreal Engine（虚幻 4/5）专项支持**：自动跳过启动壳直连 `*-Win64-Shipping.exe`；内置 `.sav` 可视化编辑器（支持 GVAS 与 UE4/UE5 多块 Zlib 压缩存档及 UE 5.4+ 布局）与 **「★ 智能精选」**。
- **Ren'Py 专项支持**：无损挂载 `zz_agy_trainer.rpy`，游戏内按 `F8`（或 `Shift+G`）唤出浮窗修改变量/开关，支持开发者菜单（`Shift+D`）与控制台（`Shift+O`）。
- **Unity PlayerPrefs 注册表修改 & 元数据查看**：读取 `app.info` 对应的注册表键值，支持搜索修改 `int / float / string`；可折叠查看 IL2CPP / Mono 结构信息。
- **掌机模拟器（NDS / PSP / GBA）金手指**：支持 NDS `usrcheat.dat`（melonDS / DeSmuME）、PSP CWCheat 批量导入同步 `.ini`（PPSSPP）、GBA 同步 `.cht`。
- **万能存档快照箱**：支持全引擎一键创建带备注的存档快照与随时还原（还原前自动再备一份当前进度）。

### 兼容性说明

| 引擎或平台 | 支持情况 |
| --- | --- |
| RPG Maker MV / MZ | 实时修改 + 免开 MTool 实时翻译 + `F1–F4` 快捷键 + `Chronus.js` 精准锁时 + 地图传送。 |
| RPG Maker VX Ace / VX / XP | 纯 JS 离线修改 `.rvdata2` / `.rvdata` / `.rxdata` 存档 + 通用内存修改。 |
| Electron（如 Dead Extraction） | 自动读取 `app.asar` 定位 `%APPDATA%` 明文 `save.json` 可视化直改（自动备份与刷新时间戳）+ V8 内存扫描。 |
| Unreal Engine（虚幻 4/5） | 直连 `*-Win64-Shipping.exe` 内存修改 + GVAS/Zlib/UE5.4+ `.sav` 智能精选离线修改。 |
| Ren'Py | 无损挂载游戏内 `F8` 修改浮窗、开发者模式、控制台、快进未读与回滚。 |
| Unity（Mono / IL2CPP） | 兼容老版本 Unity 4/5.x；支持 PlayerPrefs 注册表修改、元数据查看、明文 JSON 与通用内存修改。 |
| 掌机模拟器（NDS / PSP / GBA） | NDS `usrcheat.dat`、PSP CWCheat（`.ini`）、GBA（`.cht`）自动识别与同步。 |
| KrKr / Tyrano / Godot / GameMaker / Bakin / Wolf / SRPG / EasyRPG | 自动识别、统一接入存档快照箱、打开存档位置与通用内存修改（Wolf 支持联动 MTool）。 |
| 加密存档或带校验的存档 | 暂不支持通用离线修改，建议使用通用内存修改器或导入已有存档。 |

### 桌面版源码和构建

进入 [desktop](desktop)，运行 `node tests/selftest.js` 和 `node tests/bridge-test.js`。直接运行 `node server.js` 可在浏览器调试。

在 Windows x64 安装 Node.js 24.16.0 x64 和 .NET Framework 4.x。将 [Microsoft.Web.WebView2 1.0.2903.40](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.2903.40) 的 NuGet 包解压到 `desktop/webview`（确保其下直接包含 `lib` 和 `runtimes`）。运行 `powershell -NoProfile -ExecutionPolicy Bypass -File desktop/build.ps1`，安装包生成在 `dist` 目录。

### 交流与反馈

- 作者：老槐树
- 官方交流与问题反馈 QQ 群：**1124031281**
- 邮箱反馈：2196618702@qq.com
- 百度网盘分流：https://pan.baidu.com/s/1kvhUlzzpmirO5OKEb6a5_A?pwd=7777 （提取码 `7777`）

## 许可证

本项目源码采用 GNU General Public License v3.0 only（GPL-3.0-only），详见 [LICENSE](LICENSE)。Windows 运行包内的 Node.js 及其依赖采用各自的许可证。

## 自愿赞助

社区版完全免费开源使用。如果工具帮到了你，欢迎自愿赞助作者老槐树。

| 微信支付 | 支付宝 |
| --- | --- |
| <img src="docs/wechat.png" width="240" alt="微信赞助收款码"> | <img src="docs/alipay.jpg" width="240" alt="支付宝赞助收款码"> |
