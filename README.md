<h1 align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/feiyu.svg#still">
    <img src="docs/readme/feiyu.svg" width="100%" alt="飞羽 Feiyu · Windows 上的 sing-box 本地管理器">
  </picture>
</h1>

<p align="center"><strong>简体中文</strong> · <a href="README_en.md">English</a></p>

<p align="center">
  <strong>GitHub 自动优选，AI 固定优先。</strong><br>
  飞羽是 Windows 上的 sing-box 本地管理器，可合并订阅、按网站分流，无需管理员权限或 TUN。
</p>

<p align="center">
  <a href="https://github.com/xukache/sing-box-local-manager/releases/latest/download/Feiyu-windows-x64.zip"><strong>下载 x64 便携版</strong></a> ·
  <a href="https://github.com/xukache/sing-box-local-manager/releases/latest">发布说明</a><br>
  <sub>完整解压后双击 <code>start-manager.bat</code></sub>
</p>

<p align="center">
  <a href="#快速开始"><strong>快速开始</strong></a> ·
  <a href="#分流示例">分流</a> ·
  <a href="#节点策略">节点</a> ·
  <a href="RUNBOOK.md">手册</a> ·
  <a href="RUNBOOK.md#升级迁移与回退">升级</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/nodes-dark.jpg">
  <img src="docs/readme/nodes-light.jpg" width="100%" alt="飞羽节点组。默认代理组在东京节点上自动优选，AI 专用组在新加坡节点上使用固定优先策略。">
</picture>

<p align="center"><sub>GitHub 优先选低延迟节点，AI 对话尽量保持同一出口。订阅和测速结果均为演示数据。</sub></p>

<p align="center">
  <a href="#界面预览">更多主题</a> ·
  <a href="#常见问题">常见问题</a> ·
  <a href="#从源码运行">源码运行</a>
</p>

<a name="快速开始新用户-3-步上手"></a>

## 快速开始

<a name="环境要求"></a>

推荐使用 **Windows 10 / 11 x64**。便携版已内置 sing-box、Node.js 和运行依赖，默认只提供直连。要使用代理，请准备自己的订阅链接或配置文件。

首次打开时，飞羽根据浏览器语言选择中文或英文。在页面右上角点 **English** 或 **中文** 即可切换。浏览器会记住你的选择。

### 1. 下载并解压便携版

下载 [**Feiyu-windows-x64.zip**](https://github.com/xukache/sing-box-local-manager/releases/latest/download/Feiyu-windows-x64.zip)，将整个 `Feiyu` 文件夹解压到可写目录，例如 `D:\Apps\Feiyu`。

从[最新发布页](https://github.com/xukache/sing-box-local-manager/releases/latest)下载时，在 **Assets** 中选择同名文件。`Source code` 和仓库的 `Code → Download ZIP` 只含源码，需[自行准备运行环境](#从源码运行)。

下载后可按[校验步骤](RUNBOOK.md#下载与校验)核对 SHA-256。已有旧版或正在使用源码版的用户，请先[备份并迁移配置](RUNBOOK.md#4-本地数据隐私边界与备份)，再启动新目录中的飞羽。

<a name="步骤-2双击启动管理器"></a>

### 2. 打开管理页

打开解压后的 `Feiyu` 文件夹，双击 **`start-manager.bat`**。首次启动会从[示例配置](config.example.json)生成本地 `config.json`，自动打开浏览器，无需联网安装依赖。管理页默认地址是 `http://127.0.0.1:18080`，端口被占用时会自动顺延。

<a name="步骤-3导入订阅并启用规则路由"></a>

### 3. 让 GitHub 走代理

1. **导入订阅**。在「订阅 → 导入订阅」粘贴 HTTP/HTTPS 链接，或选择本地 Clash YAML、sing-box JSON 文件，点击「导入」。
2. **设置路由**。在「路由」选择「仅规则走代理」。开启 GitHub 预设，出口选「默认代理」。关闭不需要的预设，点击「保存并应用」。
3. **加入节点池**。回到「订阅」，打开新订阅卡片上的开关，确认显示「已加入节点池」或「节点池运行中」。在「节点」页确认「默认代理」组至少有一个成员。
4. **启动代理**。在「总览」选「规则」模式，打开「系统代理」开关，点击「启动代理」。看到「代理运行中」和系统代理「已开启」后，用遵循系统代理的浏览器访问 GitHub。

> **订阅卡片只有「切换使用」？** 先回到「路由」点「保存并应用」，再检查订阅开关。
>
> **节点组显示 0 个成员？** 空组会回退到直连。先检查订阅开关，再编辑节点组的「包含关键词」和「排除关键词」，保存后重新检查成员数。

<a name="核心特性"></a>

## 分流示例

在「路由」里输入 `github.com`，点击 **测试去向**。按上面的配置，结果应显示「走代理 · 默认代理」和「预设服务包 · GitHub」。测试会预览未保存的规则。点击「保存并应用」后，再用浏览器检查实际连通性。

![飞羽路由页。github.com 命中 GitHub 预设并走默认代理，AI 服务另走 AI 专用组。](docs/readme/routing-light.jpg)

要让 AI 服务单独走一组节点，先到「节点」编辑 **AI 专用** 组，确认有可用成员，选择「固定优先 · 智能故障转移」并保存。再到「路由」开启「AI 服务」预设，出口选「AI 专用」，点击「保存并应用」。

在「仅规则走代理」模式下，只开启这两个预设时，可以用三个域名检查结果。

| 测试域名 | 预设与去向 |
| --- | --- |
| `github.com` | GitHub → 默认代理 |
| `chatgpt.com` | AI 服务 → AI 专用 |
| `example.org` | 未命中 → 直连 |

- 想给**单个网站设例外**，点「添加规则」，按精确域名、域名后缀、关键词或 IP 段指定去向。自定义规则从上到下匹配，优先于预设。
- 想让**公司内网绕过系统代理**，把内网域名加入「设置 → 系统代理直连域名」。
- 想让**未命中的海外网站也走代理**，切换到「国内直连其余代理」。首次使用可能需要下载国内规则集。

## 节点策略

在「订阅」里打开多份订阅的开关，再到「节点」里新建或编辑节点组。每组可以筛选订阅来源和节点名称，单独选择切换策略。

- **自动优选** 适合日常浏览。飞羽定时测延迟，优先考虑同地区节点，避免因小幅波动频繁切换。
- **固定优先** 适合 AI 对话。当前节点可用就一直用。AI 探测连续失败或订阅耗尽时，优先尝试同地区备用节点。原节点恢复后不自动切回。
- **故障转移** 适合有明确主备顺序的线路。每次巡检按顺序选第一个可用节点。
- **手动选择** 让你指定节点或子组。选择子组时，子组仍按自己的策略运行。

延迟低但下载慢时，点节点旁的仪表盘做**真实下载测速**，比较 MB/s。测速使用独立通道，会消耗订阅流量。你可以在「设置」中开启节点自动切换桌面通知。[查看巡检间隔和切换条件](RUNBOOK.md#3-路由分流跨订阅节点组与巡检机制)

## 界面预览

侧栏的调色板提供 **9 套主题** 和字体设置。每套主题都支持浅色、深色和跟随系统。下图是「暖窗新岁」的昼夜两版，点击可看大图。

<p align="center">
  <a href="docs/readme/newyear-light.jpg"><img src="docs/readme/newyear-light.jpg" width="49%" alt="暖窗新岁浅色总览，冬日窗台和橘猫旁显示当前节点、代理状态和订阅余量"></a>
  <a href="docs/readme/newyear-dark.jpg"><img src="docs/readme/newyear-dark.jpg" width="49%" alt="暖窗新岁深色总览，窗外烟花映着深色面板和节点测速列表"></a>
</p>

## 常见问题

<details>
<summary><strong>关闭浏览器后，代理还在运行吗？</strong></summary>

还在运行。只想停代理，点「总览 → 停止代理」。要一并关闭后台服务，点「设置 → 退出管理器」。需要登录 Windows 后自动运行，可以开启「设置 → 登录后后台启动」。

</details>

<details>
<summary><strong>重启、升级或异常退出后，怎样恢复系统代理？</strong></summary>

升级前，关闭旧版「登录后后台启动」并退出管理器。将新版解压到新目录，按[升级与回退步骤](RUNBOOK.md#升级迁移与回退)迁移个人配置。旧目录保留到验证完成，两个版本不要同时运行。

在同一目录再次双击 `start-manager.bat` 即可重启。飞羽会尝试保留自己接管的代理地址，内核重启时连接可能短暂中断。[了解重启保护](RUNBOOK.md#重启期间的系统代理保护)

管理页仍可用时，点「设置 → 恢复原代理」。异常退出后若浏览器无法上网，确认管理器已退出，再双击**原安装目录**中的 `recover-proxy.bat`。保留 `manager/runtime/proxy-recovery.json`，详见[紧急恢复](RUNBOOK.md#53-异常退出后无法上网)。

</details>

<details>
<summary><strong>浏览器能访问，为什么终端或其他应用不走代理？</strong></summary>

部分应用需要单独配置代理。按「总览」显示的地址填写，示例配置默认使用 HTTP `127.0.0.1:2334` 和 SOCKS5 `127.0.0.1:2333`。管理页的端口只用于打开界面。[查看端口说明](RUNBOOK.md#2-端口与服务架构)

</details>

<details>
<summary><strong>订阅导入失败，或想更新已有节点？</strong></summary>

先确认链接返回 Clash YAML 或 sing-box JSON 配置。飞羽只转换[兼容矩阵](docs/clash-compatibility-matrix.md)列出的 Clash 字段。已有链接请用订阅卡片菜单中的「重新导入」更新节点。「刷新用量」只更新额度。本地文件更新后需重新选择文件导入。

</details>

<details>
<summary><strong>哪些数据留在本机？反馈问题时能发什么？</strong></summary>

管理页只监听本机回环地址。订阅地址、节点凭据和运行配置保存在本地文件中。反馈时提供系统版本、内核版本、复现步骤和脱敏后的错误信息即可。请勿上传订阅链接、`config.json`、`manager/subscriptions/` 或 `manager/runtime/`。[查看本地数据和迁移清单](RUNBOOK.md#4-本地数据隐私边界与备份)

</details>

<a name="目录结构"></a>

## 开发与测试

<a name="步骤-1获取仓库并放入-sing-boxexe"></a>

### 从源码运行

后端使用 Node.js ESM，前端是原生 HTML、CSS 和 JavaScript，无需构建。

1. 在 Windows 上安装 [Node.js](https://nodejs.org/zh-cn/download) 和随附的 npm。建议使用 24.x，[当前依赖](manager/package-lock.json)要求至少 22.19.0。
2. [下载飞羽源码 ZIP](https://github.com/xukache/sing-box-local-manager/archive/refs/heads/main.zip) 并解压，或运行 `git clone https://github.com/xukache/sing-box-local-manager.git`。
3. 在 [sing-box 官方发布页](https://github.com/SagerNet/sing-box/releases) 下载与[版本清单](release/versions.json)中 `singBox.version` 对应的 `windows-amd64` 压缩包，把 `sing-box.exe` 和 `libcronet.dll` 放到与 `start-manager.bat` 同一目录。
4. 双击 `start-manager.bat`。源码版首次启动会通过 npm 联网安装依赖。

### 运行测试

从仓库根目录执行以下命令。

```powershell
Set-Location manager
npm.cmd ci --ignore-scripts
npm.cmd test
```

测试包含真实的 sing-box 内核检查。全新克隆的仓库没有个人订阅和路由配置，会自动跳过依赖这些数据的检查。

### 发布便携版

在 [GitHub Actions](https://github.com/xukache/sing-box-local-manager/actions/workflows/release.yml) 手动运行工作流可以试打包。维护者推送新的 `vX.Y.Z` 标签并通过检查后，工作流会发布正式版，下载链接随 Latest 自动切换。[查看发布手册](release/README.md)

[源码目录](manager/README.md) · [界面设计](DESIGN.md) · [开发约定](AGENTS.md) · [报告问题](https://github.com/xukache/sing-box-local-manager/issues)

## 许可与致谢

飞羽管理器采用 [MIT 许可证](LICENSE)。感谢 [sing-box](https://github.com/SagerNet/sing-box) 提供代理内核。内置的[霞鹜文楷](manager/public/assets/fonts/LXGWWenKai-OFL.txt)和 [Inter](manager/public/assets/fonts/Inter-OFL.txt) 均遵循 SIL Open Font License 1.1。
