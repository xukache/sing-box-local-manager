# 飞羽 · 管理器源码 (`manager/`)

推荐下载 [最新版 Windows x64 便携包](https://github.com/xukache/sing-box-local-manager/releases/latest/download/Feiyu-windows-x64.zip)，完整解压后双击 `start-manager.bat`。[查看快速开始](../README.md#快速开始)

Windows 本地代理管理器，基于原生 Node.js（ESM）+ 原生前端（零构建、无外部 CDN）管理 sing-box，无需管理员权限或 TUN。使用的内核和 Node.js 版本见[版本清单](../release/versions.json)。

> - 日常运维、启动/重启、系统代理恢复与排错：见根目录 [RUNBOOK.md](../RUNBOOK.md)
> - 主题、字体与组件规范：见根目录 [DESIGN.md](../DESIGN.md)
> - 开发协作与工程红线：见根目录 [AGENTS.md](../AGENTS.md)
> - Clash 兼容矩阵：见根目录 [docs/clash-compatibility-matrix.md](../docs/clash-compatibility-matrix.md)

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

```powershell
# 全量自动化单元与内核测试
Set-Location manager
node --test --test-isolation=none test/unit/*.test.mjs

# 启动服务（开发调试）
node src/server.mjs
```

安装锁定依赖：

```bat
npm ci --prefix manager
```
