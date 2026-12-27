## 飞羽 {{version}} · Windows x64 便携版

**在下方 Assets 下载 `Feiyu-windows-x64.zip`。** [本版使用手册](https://github.com/xukache/sing-box-local-manager/blob/{{commit}}/RUNBOOK.md)

**中文 / English** · 首次打开时，飞羽根据浏览器语言选择中文或英文。点右上角的语言按钮即可切换，保留当前页面和未保存的修改。中文默认使用霞鹜文楷，英文默认使用 Inter，两款字体均可离线使用。手动选择的字体优先。

**English quick start** · Download `Feiyu-windows-x64.zip` from Assets, extract the entire folder and run `start-manager.bat`. Select **English** in the top right if the dashboard opens in Chinese. Your browser remembers your choice. [Setup and upgrade guide](https://github.com/xukache/sing-box-local-manager/blob/{{commit}}/README_en.md)

适用于 Windows 10 / 11 x64。内置 sing-box {{kernel}}、配套 DLL、Node.js {{node}} 和运行依赖。首次使用无需另外安装环境。默认配置只提供直连，请自备订阅或配置文件。

### 首次使用

1. 将整个 `Feiyu` 文件夹解压到可写目录。若下载的是 `Source code`，请改用上面的便携包。
2. 双击 `Feiyu\start-manager.bat`，在管理页导入自己的订阅。
3. 在「路由」中设置分流，点「保存并应用」。回到「订阅」启用目标订阅，确认节点组有可用成员，再到「总览」启动代理。

### 从旧版升级

先关闭旧版登录自启并退出，按[备份清单](https://github.com/xukache/sing-box-local-manager/blob/{{commit}}/RUNBOOK.md#4-本地数据隐私边界与备份)迁移到新目录。保留旧目录直到新版验证通过。请勿同时运行两份飞羽。

### 校验与源码

从本页下载 `SHA256SUMS.txt`。在下载目录打开 PowerShell，运行 `Get-FileHash .\Feiyu-windows-x64.zip -Algorithm SHA256`，将结果与文件中的 SHA-256 比对。

飞羽采用 MIT 许可证。随包分发的 [sing-box {{kernel}}](https://github.com/SagerNet/sing-box/releases/tag/v{{kernel}}) 来自官方，未修改，遵循 GPL-3.0-or-later。[内核源码](https://github.com/SagerNet/sing-box/archive/refs/tags/v{{kernel}}.zip) 随包放在 `sources` 目录中。[Cronet 构建源码](https://github.com/SagerNet/cronet-go/tree/{{cronet}}) 及许可信息见包内 `THIRD-PARTY.txt`。
