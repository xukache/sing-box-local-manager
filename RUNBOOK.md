# RUNBOOK.md — sing-box 本地管理器运维与使用手册

面向日常使用、版本升级、故障排查与紧急恢复的操作手册。

## 1. 快速启停与日常使用

| 场景 | 操作方式 | 说明 |
|---|---|---|
| 启动 / 重启管理器 | 双击根目录 `start-manager.bat` | 若已有旧实例在运行，先平滑停止代理并退出旧进程，再重新启动新版并打开管理页（默认 `http://127.0.0.1:18080`） |
| 代码升级后重载 | 直接双击 `start-manager.bat` | 自动走 `--restart` 平滑重启流程，无需先手动退出 |
| 系统托盘快捷操作 | 左键托盘图标打开管理页；右键托盘图标 | 支持一键启停代理、切换系统代理/规则模式/节点组、立即巡检、重启内核与退出管理器；图标颜色实时反映状态（绿=系统代理已开、蓝=仅本地运行、灰=已停止、红=异常） |
| 仅停代理不退管理页 | 「总览 → 停止代理」或右键托盘 | 停止 `sing-box.exe` 并恢复 Windows 原系统代理设置 |
| 开机/登录后台自启 | 「设置 → 登录后后台启动」 | 管理当前用户启动目录 `SingBoxLocalManager.lnk`，无需管理员权限 |
| 紧急恢复系统代理 | 先退出管理器，再双击 `recover-proxy.bat` | 按 `manager/runtime/proxy-recovery.json` 恢复原 HKCU 代理设置 |

> 关闭浏览器标签页不会停止后台代理；移动项目目录或更换 Node.js 路径前，请先关闭「登录后后台启动」，移动后再重新开启以刷新快捷方式路径。

## 2. 端口与服务架构

所有监听地址均严格绑定在回环 `127.0.0.1`：

| 端口 | 用途 | 备注 |
|---|---|---|
| `18080`（冲突时自动顺延至 `18099`） | 本地管理页 HTTP 服务 | 运行记录写入 `manager/runtime/instance.json` |
| `2334` | 本地 HTTP / Mixed 代理入站 | Windows 系统代理与普通浏览器入口 |
| `2333` | 本地 SOCKS5 代理入站 | 供终端/客户端手动配置 |
| `9090` | `sing-box` Clash API | 随机 64 位 Bearer 密钥仅保留在服务端内存与临时运行配置 |
| 动态空闲端口（`2335+`） | `subscription-in` | 代理运行期间下载订阅的专用代理通道 |
| 动态空闲端口（`2336+`） | `speedtest-in` | 真实下载测速的隔离通道，不影响当前正常上网流量 |

## 3. 路由分流、跨订阅节点组与巡检机制

- **默认白名单走代理（「路由」页）**：默认 `route.final = direct`，未命中规则的流量全部直连国内网络，仅启用预设服务包（如 AI / Google / GitHub）或自定义规则命中的站点走对应 VPN 节点组；同时保留一键切回「国内直连其余代理（黑名单直连）」的能力。
- **跨订阅节点池（「订阅」页）**：每个订阅通过「参与节点池」开关决定是否合并进当前运行实例，支持同时启用多个机场作为冗余备份。
- **自定义节点组（「节点」页）**：
  - 支持 **自动优选**（定时测 HTTP 204 延迟，超出防抖容差自动切最快）、**故障转移**（按顺序优先，当前节点挂了才切下一个）、**手动选择**（固定节点或嵌套引用子组）。
  - 默认每 **30 分钟** 巡检一次（超时 5s、容差 50ms），温和热切不中断现有长连接；订阅流量刷新显示「已耗尽」时自动避让并切到其他可用订阅。
  - 节点组切换时记录切换历史，并触发 Windows 桌面通知（可在「设置 → 节点自动切换桌面通知」静音或测试）。
- **真实下载测速（MB/s）**：点击节点组或单节点的仪表盘图标即可通过 `speedtest-in` 隔离通道测真实吞吐量，识别“低延迟但卡死”的假活节点。
- **系统层绕过（「设置 → 系统代理直连域名」）**：专用于让公司内网或本地地址（如 `*.corp.example.com`、`10.x.x.x`）写入 Windows `ProxyOverride` 彻底绕过代理；公网分流统一在「路由」页配置。

## 4. 本地数据、隐私边界与备份

以下路径均为**本机用户数据**（已在 `.gitignore` 中忽略，**切勿提交或对外分享**）：

| 路径 | 内容 |
|---|---|
| `config.json` | 基础模板配置（管理器从不覆盖此文件） |
| `manager/routing-policy.json` | 路由规则、预设开关、自定义节点组、启用订阅池与通知设置 |
| `manager/browser-bypass.json` | Windows 系统代理的直连绕过域名（公司内网与系统层绕过） |
| `manager/preferences.json` | 代理模式、系统代理与自启偏好 |
| `manager/subscriptions/` | 订阅元数据、源地址（仅用于刷新用量）、配置快照与缓存 |
| `manager/runtime/` | 运行期临时配置 `config.json`、进程锁 `manager.lock`、实例记录 `instance.json`、系统代理恢复日志 `proxy-recovery.json`、持久化日志 `controller.log`、首次自动编译缓存的原生助手与托盘（`win-helper.exe` / `win-tray.exe`） |

**迁移到新电脑**：复制代码目录 + 上述 4 个本地配置文件及 `manager/subscriptions/` + 根目录 `sing-box.exe` / `libcronet.dll`，双击 `start-manager.bat` 即可恢复全部订阅、规则与节点组。

## 5. 常见故障排查

### 5.1 某个网站该走 VPN 却直连（或反之）
1. 打开管理页「路由」页，在顶部「测试去向」输入框输入该域名/网址，确认命中的是自定义规则、预设包、系统层绕过还是默认兜底。
2. 若希望覆盖预设包，添加一条自定义规则（优先级高于所有预设包）并点击「保存并应用」。
3. 若是公司内网域名且系统 DNS 才能解析，将其加入「设置 → 系统代理直连域名」。

### 5.2 启动失败或提示端口被占用
1. 查看 `manager/runtime/controller.log` 与 `manager/runtime/sing-box.log` 末尾的 `ERROR` / `FATAL` 记录。
2. 确认没有命令行残留的 `sing-box.exe` 占用 `2333` / `2334` / `9090` 端口：
   ```powershell
   Get-Process sing-box -ErrorAction SilentlyContinue
   netstat -ano | Select-String ':2333|:2334|:9090'
   ```
3. 手动验证运行配置语法：
   ```powershell
   .\sing-box.exe check -c manager\runtime\config.json
   ```

### 5.3 断电或强杀后浏览器无法上网（系统代理残留）
1. 关闭残留的管理器进程后，双击根目录 `recover-proxy.bat`。
2. 如提示“系统代理已被其他软件修改”，请打开「Windows 设置 → 网络和 Internet → 代理」手动关闭“使用代理服务器”。

### 5.4 桌面通知未弹出
1. 在「设置 → 节点自动切换桌面通知」点击「测试通知」。
2. 确认 Windows「专注助手 / 勿扰模式」未屏蔽通知，且系统通知总开关已开启。

### 5.5 PowerShell 运行 `npm` 报 ExecutionPolicy 拦截
Windows PowerShell 5.1 默认禁止 `.ps1` 脚本时，直接用 `node` 或 `cmd /c npm` 执行：
```powershell
Set-Location manager
node --test --test-isolation=none test/unit/*.test.mjs
```

## 6. 开发验证与发布检查

| 检查项 | 命令 |
|---|---|
| 全量单元与真实 `sing-box` 内核测试 | `Set-Location manager; node --test --test-isolation=none test/unit/*.test.mjs` |
| 前端/后端 JS 语法检查 | `node --check manager\src\server.mjs`（以及修改的 `.mjs`/`.js`） |
| PowerShell 助手语法检查 | `$e=$null; [System.Management.Automation.Language.Parser]::ParseFile('manager\src\platform\windows-notify.ps1',[ref]$null,[ref]$e); $e` |
| 真实服务联调检查（代理停止状态下） | `node manager/test/e2e/live-check.mjs` |
| 安装/修复锁定依赖 | `cmd /c npm ci --prefix manager` |
