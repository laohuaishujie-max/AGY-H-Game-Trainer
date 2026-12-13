# AGY 黄油修改器 · 社区版

面向 RPG Maker MV / MZ 制作的 18+ 单机游戏（黄油），支持在 Windows 本机实时调整游戏数据。打开即可使用，无需账号、设备码或激活码。游戏目录和每款游戏的设置保存在自己的电脑上。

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
