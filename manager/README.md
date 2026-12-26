# 飞羽 · 管理器源码 (`manager/`)

推荐下载 [最新版 Windows x64 便携包](https://github.com/xukache/sing-box-local-manager/releases/latest/download/Feiyu-windows-x64.zip)，完整解压后双击 `start-manager.bat`。[查看快速开始](../README.md#快速开始)

Windows 本地代理管理器，基于原生 Node.js（ESM）+ 原生前端（零构建、无外部 CDN）管理 sing-box，无需管理员权限或 TUN。使用的内核和 Node.js 版本见[版本清单](../release/versions.json)。

[使用与恢复手册](../RUNBOOK.md) · [便携版打包与发布](../release/README.md) · [界面设计](../DESIGN.md) · [开发约定](../AGENTS.md) · [Clash 兼容矩阵](../docs/clash-compatibility-matrix.md)

## 目录结构

```text
manager/
├── launch.mjs                # 开机自启快捷方式兼容入口（转发至 src/cli/launch.mjs）
├── package.json
├── src/
│   ├── server.mjs            # 本地回环 HTTP 服务、CSP 与静态资源白名单
│   ├── cli/                  # CLI 入口（launch / recover / convert-clash-import）
│   ├── core/                 # 内核配置、进程与总控制器（config / controller / processes）
│   ├── routing/              # 预设规则、路由策略、跨订阅合成与巡检测速调度（presets / policy / composer / scheduler / sticky）
│   ├── subscriptions/        # 订阅服务、存储、拉取、解析、用量与 Clash 转换清洗
│   └── platform/             # Windows 系统适配层（proxy / proxy-restart / startup / bypass / notifier + windows-*.ps1）
├── public/
│   ├── index.html
│   ├── styles/style.css
│   └── scripts/              # theme / icons / app / routing / groups / subscriptions
└── test/
    ├── unit/                 # 自动化单元与真实内核集成测试（*.test.mjs）
    ├── e2e/                  # 浏览器 UI 与实机联调验证脚本
    └── fixtures/             # 测试夹具
```

## 常用命令

以下命令均从**源码仓库根目录**运行。先按[源码安装步骤](../README.md#从源码运行)准备 Node.js、npm、`sing-box.exe` 和 `libcronet.dll`。便携版用户无需执行这些命令。

```powershell
# 按锁文件安装依赖
npm.cmd ci --prefix manager --ignore-scripts

# 运行单元与真实内核测试
npm.cmd test --prefix manager
```

开发调试时，先确认当前目录没有其他正在运行的飞羽实例。执行以下命令后，打开终端输出的本地地址。

```powershell
node manager/src/server.mjs
```

## 运行环境与数据

- 源码版使用系统中的 Node.js 和 npm。便携版使用根目录的 `runtime/node.exe` 和预装依赖。两种版本都由 `start-manager.bat` 启动，重复执行会重启同一目录的管理器。
- `manager/runtime/` 保存本机进程记录、临时配置、日志和代理恢复记录。它与便携包的 `runtime/` 用途不同。升级时只复制[备份清单](../RUNBOOK.md#需要备份的内容)列出的个人数据。
- 自动化测试应使用独立临时目录，模拟 Windows 系统代理和登录启动设置。干净副本没有真实订阅，相关用例会跳过。运行实机联调前先看[联调条件](../RUNBOOK.md#6-开发验证与发布检查)。
