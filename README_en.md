<h1 align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/feiyu.svg#still">
    <img src="docs/readme/feiyu.svg" width="100%" alt="Feiyu · A local sing-box manager for Windows">
  </picture>
</h1>

<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong></p>

<p align="center">
  <strong>Use a fast proxy for GitHub and a stable one for AI.</strong><br>
  Manage sing-box on Windows. Combine subscriptions and set per-site rules without admin rights or TUN.
</p>

<p align="center">
  <a href="https://github.com/xukache/sing-box-local-manager/releases/latest/download/Feiyu-windows-x64.zip"><strong>Download x64 ZIP</strong></a> ·
  <a href="https://github.com/xukache/sing-box-local-manager/releases/latest">Releases</a><br>
  <sub>Unzip, then run <code>start-manager.bat</code>.</sub>
</p>

<p align="center">
  <a href="#quick-start"><strong>Start</strong></a> ·
  <a href="#routing-example">Routing</a> ·
  <a href="#node-selection">Nodes</a> ·
  <a href="RUNBOOK.md#升级迁移与回退">Upgrade</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/nodes-dark.jpg">
  <img src="docs/readme/nodes-light.jpg" width="100%" alt="Feiyu node groups. The default group automatically selects a Tokyo server. The AI group stays on a Singapore server.">
</picture>

<p align="center"><sub>GitHub favors low latency. AI chats stay on one proxy while it remains available. The subscriptions and speed tests shown here use sample data.</sub></p>

<p align="center">
  <a href="#themes">Themes</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="RUNBOOK.md">Guide</a> ·
  <a href="#run-from-source">Source</a>
</p>

## Quick start

We recommend **Windows 10 or 11 x64**. The portable ZIP includes sing-box, Node.js, and all runtime dependencies. Traffic goes directly to its destination until you add your own proxy subscription or configuration file and enable routing.

Feiyu opens in English unless your browser language is Chinese. Select **English** or **中文** in the top right to switch languages. Your browser remembers your choice. The screenshots and [detailed guide](RUNBOOK.md) use Chinese labels.

### 1. Download and extract Feiyu

Download [**Feiyu-windows-x64.zip**](https://github.com/xukache/sing-box-local-manager/releases/latest/download/Feiyu-windows-x64.zip) and extract the entire `Feiyu` folder to a location you can write to, such as `D:\Apps\Feiyu`.

On the [latest release page](https://github.com/xukache/sing-box-local-manager/releases/latest), look for the same filename under **Assets**. GitHub’s **Source code** archives and **Code → Download ZIP** require [additional setup](#run-from-source).

To verify the download, compare its SHA-256 hash with `SHA256SUMS.txt` from the same release. See the [verification steps](RUNBOOK.md#下载与校验). If you already use Feiyu, including a copy run from source, [back up and migrate your settings](RUNBOOK.md#4-本地数据隐私边界与备份) before starting the new copy.

### 2. Open the dashboard

Open the extracted `Feiyu` folder and double-click **`start-manager.bat`**. On first launch, Feiyu creates a local `config.json` from the [example configuration](config.example.json) and opens your browser without downloading any dependencies. The dashboard defaults to `http://127.0.0.1:18080`. If that port is busy, Feiyu tries the next port.

### 3. Route GitHub through a proxy

1. **Import a subscription.** Open **Subscriptions → Import subscription** (订阅 → 导入订阅). Paste an HTTP or HTTPS link, or select a local Clash YAML or sing-box JSON file. Click **Import** (导入).
2. **Set up routing.** In **Routing** (路由), select **Direct by default** (仅规则走代理). Enable the GitHub preset and choose **Default proxy** (默认代理) as its destination. Disable any unwanted presets and click **Save & apply** (保存并应用).
3. **Add nodes to the pool.** Return to **Subscriptions** and turn on the switch on the new subscription card. Look for **In pool** (已加入节点池) or **Pool active** (节点池运行中). In **Nodes** (节点), check that the default proxy group has at least one member.
4. **Start the proxy.** In **Overview** (总览), select **Rule** mode (规则), turn on **System proxy** (系统代理), and click **Start proxy** (启动代理). Once you see **Proxy running** (代理运行中) and **On** (已开启) for the system proxy, visit GitHub in a browser that uses Windows proxy settings.

> **Only see a button to switch subscriptions (切换使用)?** Go back to Routing, click Save & apply, then look for the switch again.
>
> **No members in the group?** Empty groups fall back to a direct connection. Check the subscription switch, then edit the group’s **Include** (包含关键词) and **Exclude** (排除关键词) filters. Save and check the member count again.

## Routing example

In Routing, enter `github.com` and click **Test route** (测试去向). With the settings above, you should see the default proxy group (走代理 · 默认代理) and the GitHub preset (预设服务包 · GitHub). This preview includes unsaved changes. Click Save & apply, then visit GitHub in your browser to check the connection.

![Routing preview for github.com. GitHub uses the default proxy group, while AI services use a separate group.](docs/readme/routing-light.jpg)

To use a separate group for AI services, open Nodes and edit the **AI only** group (AI 专用). Check that it has available members, select **Sticky failover** (固定优先 · 智能故障转移), and save. In Routing, enable the **AI services** preset (AI 服务), choose the AI group, and click Save & apply.

With only those two presets enabled and **Direct by default** selected, test these three domains.

| Domain | Matched preset and destination |
| --- | --- |
| `github.com` | GitHub → Default proxy |
| `chatgpt.com` | AI services → AI group |
| `example.org` | No match → Direct |

- **Make an exception for one site.** Click **Add rule** (添加规则). Match an exact domain, domain suffix, keyword, or IP range and choose its destination. Feiyu evaluates custom rules from top to bottom before presets.
- **Bypass the system proxy for an intranet.** Add internal domains under **Settings → System proxy exceptions** (设置 → 系统代理直连域名).
- **Proxy other sites outside China.** Select **Proxy outside China** (国内直连其余代理). Feiyu may need to download a rule set the first time.

## Node selection

Enable multiple subscriptions in Subscriptions, then create or edit groups in Nodes. Each group can filter nodes by subscription and name and use its own selection strategy.

- **Auto select** (自动优选) works well for browsing. Feiyu checks latency periodically, favors nodes in the same region, and avoids switching when latency changes only slightly.
- **Sticky failover** (固定优先) keeps AI chats on the current node while it works. If consecutive AI checks fail or the subscription runs out of data, Feiyu tries backups in the same region first. It stays on the new node when the old one recovers.
- **Failover** (故障转移) works with an ordered list of primary and backup nodes. Each check selects the first available node.
- **Manual** (手动选择) lets you choose a node or a subgroup. Subgroups keep their own selection strategies.

If latency is low but downloads are slow, click the gauge next to a node to **test download speed** in MB/s. Each test uses a separate connection and counts against your data allowance. You can enable desktop notifications for automatic switches in Settings. [See check intervals and switching criteria](RUNBOOK.md#3-路由分流跨订阅节点组与巡检机制).

## Themes

The palette in the sidebar offers **nine themes** and font settings. Each theme supports light, dark, and system modes. English uses Inter and Chinese uses LXGW WenKai. Both are available offline. If you set a custom font, select **Use theme font** to restore automatic switching.

Select either screenshot to view the **New Year** (暖窗新岁) theme at full size.

<p align="center">
  <a href="docs/readme/newyear-light.jpg"><img src="docs/readme/newyear-light.jpg" width="49%" alt="Light New Year dashboard with a ginger cat on a winter windowsill, the active node, proxy status, and remaining data"></a>
  <a href="docs/readme/newyear-dark.jpg"><img src="docs/readme/newyear-dark.jpg" width="49%" alt="Dark New Year dashboard with fireworks outside the window and a list of node speed tests"></a>
</p>

## FAQ

<details>
<summary><strong>Does the proxy keep running when I close the browser?</strong></summary>

Yes. To stop the proxy alone, choose **Overview → Stop proxy** (总览 → 停止代理). To shut down the background service as well, choose **Settings → Exit manager** (设置 → 退出管理器). To start automatically when you sign in to Windows, enable **Start in the background at sign-in** (登录后后台启动) in Settings.

</details>

<details>
<summary><strong>How do I restore my system proxy after a restart, upgrade, or crash?</strong></summary>

Before upgrading, turn off automatic startup and quit the old manager. Extract the new ZIP to a separate folder and follow the [upgrade and rollback instructions](RUNBOOK.md#升级迁移与回退) to migrate your settings. Keep the old folder until you verify the new installation. Run only one copy at a time.

To restart the manager, double-click `start-manager.bat` again in the same folder. Feiyu tries to keep the proxy address it manages. Connections may drop briefly while sing-box restarts. [Learn how restart protection works](RUNBOOK.md#重启期间的系统代理保护).

If the dashboard still opens, choose **Settings → Restore proxy** (设置 → 恢复原代理). If your browser loses internet access after a crash, make sure the manager has exited. Then double-click `recover-proxy.bat` in the **original installation folder**. Keep `manager/runtime/proxy-recovery.json` in place. See [emergency recovery](RUNBOOK.md#53-异常退出后无法上网).

</details>

<details>
<summary><strong>Why does the proxy work in my browser but not in my terminal or another app?</strong></summary>

Some apps require manual proxy settings. Use the addresses shown in Overview. The example configuration uses `127.0.0.1:2334` for HTTP and `127.0.0.1:2333` for SOCKS5. The dashboard port serves only the local interface. [See all ports](RUNBOOK.md#2-端口与服务架构).

</details>

<details>
<summary><strong>Why did my import fail? How do I update existing nodes?</strong></summary>

Check that the link returns Clash YAML or sing-box JSON. Feiyu converts only the Clash fields listed in the [compatibility matrix](docs/clash-compatibility-matrix.md). For a subscription URL, choose **Reimport** (重新导入) from the card menu to update the nodes. **Refresh usage** (刷新用量) only updates the quota. To update a local configuration, select the file again and import it.

</details>

<details>
<summary><strong>What stays on my computer? What can I share in a bug report?</strong></summary>

The dashboard listens only on the local loopback address. Feiyu stores subscription URLs, node credentials, and runtime configuration in local files. Include your Windows and sing-box versions, steps to reproduce the problem, and error messages with sensitive details removed. Never upload subscription links, `config.json`, `manager/subscriptions/`, or `manager/runtime/`. [See the local data and migration checklist](RUNBOOK.md#4-本地数据隐私边界与备份).

</details>

## Development and testing

### Run from source

The backend uses Node.js ES modules. The frontend uses plain HTML, CSS, and JavaScript with no build step.

1. Install [Node.js](https://nodejs.org/en/download) with npm on Windows. We recommend Node.js 24.x. The [current dependencies](manager/package-lock.json) require at least 22.19.0.
2. [Download the source ZIP](https://github.com/xukache/sing-box-local-manager/archive/refs/heads/main.zip) and extract it, or run `git clone https://github.com/xukache/sing-box-local-manager.git`.
3. From the [official sing-box releases](https://github.com/SagerNet/sing-box/releases), download the `windows-amd64` archive for the `singBox.version` listed in the [version manifest](release/versions.json). Put `sing-box.exe` and `libcronet.dll` next to `start-manager.bat`.
4. Double-click `start-manager.bat`. On first launch, the source version uses npm to download and install dependencies.

### Run the tests

Run these commands from the repository root in PowerShell.

```powershell
Set-Location manager
npm.cmd ci --ignore-scripts
npm.cmd test
```

The tests include checks against the actual sing-box executable. A fresh clone has no personal subscriptions or routing settings, so the test runner skips checks that require them.

### Publish the portable ZIP

Run the [GitHub Actions workflow](https://github.com/xukache/sing-box-local-manager/actions/workflows/release.yml) manually to build and test the package. When a maintainer pushes a new `vX.Y.Z` tag and the checks pass, the workflow publishes a release. The download link automatically follows the latest stable release. [Read the release guide](release/README.md).

[Source layout](manager/README.md) · [UI design](DESIGN.md) · [Contributor guidelines](AGENTS.md) · [Report an issue](https://github.com/xukache/sing-box-local-manager/issues)

## License and credits

The Feiyu manager uses the [MIT License](LICENSE). Thanks to [sing-box](https://github.com/SagerNet/sing-box) for the proxy engine. The bundled [LXGW WenKai](manager/public/assets/fonts/LXGWWenKai-OFL.txt) and [Inter](manager/public/assets/fonts/Inter-OFL.txt) fonts use the SIL Open Font License 1.1.
