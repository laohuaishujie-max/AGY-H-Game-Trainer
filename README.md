# AGY 黄油修改器 · 社区版

面向 RPG Maker MV / MZ 制作的 18+ 单机游戏（黄油），支持在 Windows 本机实时调整游戏数据。打开即可使用，无需账号、设备码或激活码。游戏目录和每款游戏的设置保存在自己的电脑上。

## 绅士魔盒 AGY Box 2.0 Beta 7.1 · Windows x64

**[下载安装包](https://github.com/laohuaishujie-max/AGY-H-Game-Trainer/releases/download/v2.0.0-beta.7.1/AGY-Box-2.0-beta7.1-Setup.exe)** · [查看更新和校验值](https://github.com/laohuaishujie-max/AGY-H-Game-Trainer/releases/tag/v2.0.0-beta.7.1)

退出旧版后双击安装包，之后从桌面「绅士魔盒」打开。内置 Node.js，需要 Microsoft Edge WebView2 运行时。旧版与新版共用本机游戏库和端口，请勿同时启动。安装包未做数字签名。

- 独立桌面窗口，支持扫描游戏、管理存档、切换中英日韩界面和自定义主页壁纸。部分提示仍为中文。
- 「问题反馈」自动填写当前游戏、引擎和版本。支持多选或连续 Ctrl+V 粘贴，最多 9 张截图。在线提交自动合成长图，无需注册。导出邮件草稿时图片保留为独立附件。
- 在线提交会把表单和所选图片交给作者的 Cloudflare 服务，保留 30 天。请先遮挡私人信息。网络不可用时请保留草稿。
- 适用范围见下文。修改存档或解锁回想前请先备份。

### 兼容性说明

**部分游戏暂未适配。** 能加入游戏库或启动游戏，不代表能修改数值。即使使用同一引擎，不同游戏和版本的存档格式也可能不同。

| 引擎或存档类型 | Beta 7.1 支持情况 |
| --- | --- |
| 已适配的二进制存档 | 部分版本已通过作者实机验证，可修改金币、等级、经验等数值。具体可用字段以面板为准。 |
| 加密存档或带校验的存档 | 暂不支持通用离线修改。 |
| RPG Maker MV / MZ | 兼容的游戏可挂载桥接进行实时修改。回想解锁依赖开关命名，独立画廊需另行适配。 |
| 其他 Unity、ACT、SLG 游戏 | 支持部分明文 JSON 存档，单个文件上限 8 MB。ACT、SLG 是玩法分类，选择分类只会优先显示已有字段。加密、自定义二进制或带校验的存档通常需要专门适配。 |

**专用存档面板使用方法**　先退出游戏，选择游戏主程序所在的文件夹。打开「修改面板」，在「存档检测」里核对槽位和当前数值，修改后点击「备份并保存修改」。保存前会核对最新进度，确认框会显示修改前后的数值。若确认期间存档再次变化，程序会停止写入，请重新检测。保存成功后请进游戏读档确认。原档备份保存在同目录，文件名以 `.agy-时间戳.bak` 结尾。通用 JSON 编辑器仍只导出副本。

在支持的 Unity 游戏中，「高级选项」提供实验性的 32 位整数搜索，仅供离线单机使用。即使只剩一个匹配项，也可能只是显示缓存。操作前请先另存进度。

遇到不兼容的游戏，请在「问题反馈」中补充游戏版本、操作步骤和预期修改的数值，可粘贴已遮挡个人信息的截图。无需登录。

### 桌面版源码和构建

进入 [desktop](desktop)，运行 `node tests/selftest.js` 和 `node tests/bridge-test.js`。直接运行 `node server.js` 可在浏览器调试。源码默认连接作者的反馈服务，自建时可用环境变量 `AGY_FEEDBACK_URL` 指向自己的 HTTPS 接收接口。

在 Windows x64 安装 Node.js 24.16.0 x64 和 .NET Framework 4.x。将 [Microsoft.Web.WebView2 1.0.2903.40](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.2903.40) 的 NuGet 包解压到 `desktop/webview`，确保其下直接包含 lib 和 runtimes。在仓库根目录运行 `powershell -NoProfile -File desktop/build.ps1`，安装包生成在 dist 目录。第三方组件遵循各自许可证。

以下为原社区浏览器版的下载、功能说明和构建步骤。

## [v1.3.0 测试版下载](https://github.com/laohuaishujie-max/AGY-H-Game-Trainer/releases/tag/v1.3.0)

Windows x64 用户请下载下方 EXE。先退出旧版后台或重启电脑，再双击新版。

- **MV / MZ 一键解锁回想**。先另存进度，在「回想解锁」点击「一键解锁回想」。程序按开关名匹配，可能误判。按钮数字表示候选开关数，结果请进画廊确认。未命中时可展开「手动查找与对比」。独立鉴赏存档和特殊插件需单独适配。
- **Unity 和其他 Windows 游戏**。选择主程序所在目录添加到游戏库。关闭游戏并备份原档，在离线面板选择 8 MB 以内的 UTF-8 明文 JSON 存档。修改数字并导出副本，按原文件名及扩展名放回存档目录，再进游戏读档。加密、二进制、带校验的存档及 PlayerPrefs 暂不支持。
- **ACT / RPG 面板**。ACT 优先显示生命、体力、弹药，RPG 优先显示金币、经验、等级。可搜索已有数字字段，面板选择按游戏保存。

实时修改适用于兼容的 RPG Maker MV / MZ 游戏。离线编辑已用模拟目录和样例存档测试，尚未验证具体 Unity 游戏能否读回修改后的副本。

## MV / MZ 使用步骤

1. 下载社区版 Windows x64 EXE 并双击，稍等片刻，默认浏览器会打开修改器。EXE 自带 Node.js。
2. 点「添加游戏」选择游戏根目录，点「挂载桥接」，再启动游戏并读档。已经在运行的游戏第一次挂载后需要重开。
3. 等面板显示「已连接」，即可修改金币、角色、物品、变量、开关和倍率。游戏库里可以管理多款游戏，并分别保存配置。
4. 「回想解锁」支持查找候选开关和对比变化。请先在游戏内另存一个档。独立鉴赏存档及插件自定义条件需要按游戏确认。
5. 要移除桥接，关闭游戏后点「卸载还原」。首次挂载会备份插件清单。

本地页面默认使用 http://127.0.0.1:18473 。如果旧版仍在后台，请先退出旧版或重启电脑，再启动社区版。社区版 EXE 沿用当前 Windows 用户的 AGYTrainer 游戏库目录。

## 运行源码

安装 Node.js（已测试 24.16.0），下载并解压源码，双击「启动修改器.bat」，或在项目根目录运行：

```sh
node server.js
```

运行无需 npm install。源码版默认在项目根目录保存游戏库和配置，亦可通过环境变量 AGY_DATA_DIR 指定目录。

## 测试与 Windows 打包

```sh
node tests/selftest.js
node tests/bridge-test.js
```

在 Windows 上用 Node.js 24.16.0 x64 和 .NET Framework 的 C# 编译器运行 `powershell -NoProfile -ExecutionPolicy Bypass -File build.ps1`，成品在 dist 目录。打包会附上该 Node.js 版本的第三方许可证。

作者：老槐树 · 兼容问题反馈：2196618702@qq.com。反馈时请附游戏名、引擎、游戏版本及未生效的功能。

## 许可证

本项目源码采用 GNU General Public License v3.0 only（GPL-3.0-only），详见 [LICENSE](LICENSE)。Windows 运行包内的 Node.js 及其依赖采用各自的许可证，详见 windows/Node-LICENSE.rtf。

## 自愿赞助

社区版免费使用。如果工具帮到了你，欢迎自愿赞助作者老槐树。

| 微信支付 | 支付宝 |
| --- | --- |
| <img src="docs/wechat.png" width="240" alt="微信赞助收款码"> | <img src="docs/alipay.jpg" width="240" alt="支付宝赞助收款码"> |
