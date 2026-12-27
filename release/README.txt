飞羽 Feiyu  {{version}}  |  Windows 10 / 11 x64 便携版

已内置 sing-box {{kernel}}、配套 DLL、Node.js {{node}} 和运行依赖。
首次打开管理页无需安装环境。默认配置只提供直连，请自备订阅或配置文件。
已安装旧版的用户，请先看下方「升级与迁移」，再启动新版。

在页面右上角点 English 或 中文 即可切换语言。浏览器会记住你的选择。
For English, select English in the top right of the dashboard.
English guide https://github.com/xukache/sing-box-local-manager/blob/{{commit}}/README_en.md

首次使用

1. 将整个 Feiyu 文件夹解压到可写目录，例如 D:\Apps\Feiyu。
2. 双击 start-manager.bat。浏览器会打开管理页，默认地址为
   http://127.0.0.1:18080，端口被占用时会自动顺延。
3. 在「订阅 → 导入订阅」中粘贴订阅链接或选择配置文件。
4. 在「路由」选择预设和出口，点「保存并应用」。回到「订阅」，
   打开目标订阅的开关，在「节点」确认所选节点组有成员。
5. 在「总览」选择「规则」模式，按需开启「系统代理」，点「启动代理」。

升级与迁移

1. 在旧版「设置」中关闭「登录后后台启动」，再点「退出管理器」。
2. 保留旧目录。按 RUNBOOK.md 第 4 节备份个人配置和订阅。
3. 将新版解压到新目录，首次启动前复制个人配置，保留原来的相对路径。
   不要复制旧版的 manager\runtime、程序文件或运行依赖。
4. 启动新版，核对订阅、路由和节点。验证通过后可重新开启登录自启。
   如需回退，请关闭新版登录自启并退出，再打开旧版。不要同时运行两份飞羽。

常见问题

• 关闭浏览器不会退出管理器。要完全退出，请点「设置 → 退出管理器」。
• 只想恢复原系统代理时，点「设置 → 恢复原代理」。
• 异常退出后无法上网，请确认管理器已退出，再双击发生故障的那份
  飞羽目录中的 recover-proxy.bat。详见 RUNBOOK.md 第 5.3 节。
• 使用后的目录可能包含订阅链接和节点凭据。请分享官方下载地址，
  不要转发自己的安装目录、个人配置或完整日志。

完整手册    本目录的 RUNBOOK.md
最新版下载  https://github.com/xukache/sing-box-local-manager/releases/latest/download/Feiyu-windows-x64.zip
问题反馈    https://github.com/xukache/sing-box-local-manager/issues
许可与源码  见 LICENSE、THIRD-PARTY.txt、licenses 和 sources 文件夹
