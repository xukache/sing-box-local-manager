## 飞羽 {{version}} · Windows x64 便携版

1. 在 **Assets** 下载 **`Feiyu-windows-x64.zip`**，完整解压到可写目录。
2. 双击 `Feiyu\start-manager.bat` 打开管理页。
3. 导入自己的订阅，启用订阅并设置路由，到「总览」启动代理。

适用于 Windows 10 / 11 x64。已内置 sing-box {{kernel}}、配套 DLL、Node.js {{node}} 和依赖，无需单独安装。默认配置只提供直连。`Source code` 供开发者使用，不包含内核。

升级前请先退出旧版并[备份个人配置](https://github.com/xukache/sing-box-local-manager/blob/{{commit}}/RUNBOOK.md#4-本地数据隐私边界与备份)。

用 PowerShell 运行 `Get-FileHash .\Feiyu-windows-x64.zip -Algorithm SHA256`，与 `SHA256SUMS.txt` 比对。

飞羽采用 MIT 许可证。随包分发的 [sing-box {{kernel}}](https://github.com/SagerNet/sing-box/releases/tag/v{{kernel}}) 来自官方，未修改，遵循 GPL-3.0-or-later。[内核源码](https://github.com/SagerNet/sing-box/archive/refs/tags/v{{kernel}}.zip) 随包放在 `sources` 目录中。[Cronet 构建源码](https://github.com/SagerNet/cronet-go/tree/{{cronet}}) 及许可信息见 `THIRD-PARTY.txt`。
