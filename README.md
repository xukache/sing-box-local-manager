# sing-box Local Manager (Windows)

基于 **Node.js (ESM)** 与 **零构建原生前端** 的 Windows 本地 `sing-box 1.14.0` 代理管理器——面向普通用户（无需管理员权限、无需 TUN），提供类似 Clash 的规则分流、跨订阅聚合节点池、自定义节点组定时巡检与测速自动切换，以及 8 套明暗主题皮肤。

## 核心特性

- **白名单优先规则路由（「路由」页）**
  - 默认「仅规则走代理」：仅命中预设或自定义规则的站点走 VPN，其余全部直连国内网络；支持一键切回「国内直连其余代理（黑名单直连）」。
  - 内置离线常用服务预设包（AI / Google / GitHub / Telegram / YouTube / X / 海外开发社区），离线秒启，可按服务独立绑定不同节点组。
  - 支持自定义规则（域名后缀、精确域名、关键词、IP/CIDR）排序与目标绑定，内置「域名命中测试」即时排查去向。
- **跨订阅节点池与自定义节点组（「节点」页 &「订阅」页）**
  - 支持导入 HTTP/HTTPS 订阅链接或本地 Clash YAML / sing-box JSON 配置，自动清洗常见机场客户端字段并校验 `sing-box 1.14` 合法性。
  - 支持同时启用多个订阅合并运行在同一 `sing-box` 实例，自动过滤“剩余流量 / 官网 / 到期提醒”等伪节点。
  - 自定义节点组支持 **自动优选（延迟）**、**故障转移（顺序）**、**手动选择（支持嵌套子组）**，可按订阅来源与关键词/正则筛选并实时预览。
- **定时巡检、隔离下载测速与桌面通知**
  - 默认每 **30 分钟** 执行轻量 HTTP 204 连通性与延迟巡检（超时 5 秒、防抖容差 50ms、温和热切不打断已有长连接），自动避让流量耗尽的订阅。
  - 提供独立 `speedtest-in` 隔离通道的真实下载测速（MB/s），不影响当前正常上网。
  - 节点组自动切换时记录历史并弹出 Windows 桌面通知（支持设置中一键静音或测试）。
- **普通用户友好、原生系统托盘与毫秒级加速**
  - 内置零依赖 Windows 原生助手与系统托盘（首次启动自动调用系统自带 `.NET Framework csc.exe` 编译缓存到 `manager/runtime/`）：常驻 Win32 通道让系统代理开关、策略重载与桌面通知脱离 PowerShell 壳子，耗时降至毫秒级。
  - 任务栏托盘图标实时区分运行状态（绿/蓝/灰/红），左键直开管理页，右键快捷切换系统代理、模式、节点组、立即巡检、重启内核与平滑退出。
  - 仅操作当前用户 HKCU 系统代理并维护原子恢复日志，支持登录后后台自启（`SingBoxLocalManager.lnk`）。
  - 严格回环监听 `127.0.0.1`、会话令牌鉴权（托盘凭据仅经 `stdin` 传递）、CSP `script-src 'self'`、日志与错误自动脱敏凭据。
  - 内置 8 套皮肤（`classic` / `paper` / `nord` / `solar` / `tokyo` / `catppuccin` / `rose` / `clay`）× 浅/深双模式与自定义字体。

## 快速开始（新用户 3 步上手）

### 环境要求
- Windows 10 / 11（64 位）
- [Node.js 22+](https://nodejs.org/)
- `sing-box 1.14.x` Windows 可执行文件

### 步骤 1：获取仓库并放入 `sing-box.exe`
```powershell
git clone https://github.com/xukache/sing-box-local-manager.git
cd sing-box-local-manager
```
前往 [SagerNet/sing-box Releases](https://github.com/SagerNet/sing-box/releases) 下载 `sing-box-1.14.x-windows-amd64.zip`，解压其中的 **`sing-box.exe`**（以及同包内的 `libcronet.dll`，如有）放到仓库根目录。

### 步骤 2：双击启动管理器
双击根目录 **`start-manager.bat`**：
- 首次启动会自动安装 `manager/` 锁定依赖、自动从 `config.example.json` 初始化本地 `config.json` 并打开管理页（默认 `http://127.0.0.1:18080`）。
- 后续再次双击 `start-manager.bat` 会自动平滑关闭旧实例并重新启动。

### 步骤 3：导入订阅并启用规则路由
1. 在左侧 **「订阅」** 点击 **「导入订阅」**，粘贴你的 Clash / sing-box 订阅链接（支持导入多个订阅）。
2. 在左侧 **「路由」** 勾选需要走 VPN 的常用预设包（如 AI / Google / GitHub）或添加自定义规则，点击 **「保存并应用」**。
3. 在左侧 **「总览」** 点击 **「启动代理」** 并开启 **「系统代理」** 即可使用。

## 目录结构

```text
.
├── README.md                 # 项目说明与快速上手
├── RUNBOOK.md                # 日常运维、端口映射、备份迁移与故障恢复手册
├── DESIGN.md                 # UI 视觉体系、8 套皮肤语义变量与组件规范
├── AGENTS.md                 # AI 协作开发规范与工程约束
├── config.example.json       # 无凭据默认配置模板（首次启动自动复制为 config.json）
├── start-manager.bat         # 启动 / 平滑重启管理器入口
├── recover-proxy.bat         # 异常退出后的系统代理紧急恢复脚本
├── docs/                     # 技术参考（如 Clash 兼容矩阵）
└── manager/                  # 管理器应用本体（src / public / test）
```

## 开发与测试

```powershell
# 安装锁定依赖（如 PowerShell 执行策略拦截 npm.ps1，可改用 cmd /c npm ci --prefix manager）
cmd /c npm ci --prefix manager

# 运行全量自动化单元与真实 sing-box 内核测试
Set-Location manager
node --test --test-isolation=none test/unit/*.test.mjs
```

更多运维排错与架构细节请参阅 [RUNBOOK.md](RUNBOOK.md)、[DESIGN.md](DESIGN.md) 与 [AGENTS.md](AGENTS.md)。
