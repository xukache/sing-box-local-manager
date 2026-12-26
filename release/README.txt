飞羽 Feiyu  {{version}}  |  Windows 10 / 11 x64 便携版

首次使用

1. 把整个 Feiyu 文件夹解压到可写目录，例如 D:\Apps\Feiyu。
2. 双击 start-manager.bat，浏览器会自动打开本地管理页。
   默认地址为 http://127.0.0.1:18080，端口被占用时会自动顺延。
3. 在「订阅」中导入自己的订阅链接或配置文件，启用需要的订阅。
4. 在「路由」中设置分流规则，到「节点」检查可用节点。
5. 回到「总览」，确认是否开启系统代理，然后点击「启动代理」。

已包含 sing-box {{kernel}}、配套 DLL、Node.js {{node}} 和运行依赖。
首次打开管理页无需安装环境或联网下载依赖。起始配置仅提供直连。

使用与退出

• 关闭浏览器标签页后，管理器仍在后台运行。需要退出时，点「设置 → 退出管理器」。
• 若异常退出导致系统代理未恢复，先退出飞羽，再双击 recover-proxy.bat。
• 迁移前请关闭登录自启、退出管理器并备份配置。详见 RUNBOOK.md 第 4 节。
• 使用后此文件夹会保存个人配置和订阅，请勿将整个文件夹分享给他人。

使用说明    https://github.com/xukache/sing-box-local-manager#快速开始
问题反馈    https://github.com/xukache/sing-box-local-manager/issues
许可与源码  见 LICENSE、THIRD-PARTY.txt 和 licenses 文件夹
