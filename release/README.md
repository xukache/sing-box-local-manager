# 飞羽 Windows x64 便携版发布手册

[工作流与运行记录](https://github.com/xukache/sing-box-local-manager/actions/workflows/release.yml) · [最新正式版](https://github.com/xukache/sing-box-local-manager/releases/latest) · [固定下载链接](https://github.com/xukache/sing-box-local-manager/releases/latest/download/Feiyu-windows-x64.zip) · [用户升级指南](../RUNBOOK.md#升级迁移与回退)

普通用户直接下载 `Feiyu-windows-x64.zip`。维护者可用下表选择合适的操作。

| 操作 | 产物 | 公开发布 |
|---|---|---|
| 本机执行 `node release/build.mjs` | `local/release-output/` | 否 |
| 在 Actions 中手动运行 **Windows portable release** | 构建产物 `feiyu-windows-x64`，保留 7 天 | 否，即使选择标签运行也只试打包 |
| 推送到 `main` 且改动涉及 `release/` 或 `.github/workflows/release.yml` | 同上，运行 `build`，跳过 `publish` | 否 |
| 推送新的 `vX.Y.Z` 正式版标签 | 构建产物、Release 说明、ZIP 与校验文件 | 通过发布检查后自动公开，标为 Latest |

只修改根目录的 README 或 RUNBOOK 不会触发试打包。已发布的 ZIP 也不会随文档提交而改变。

## 1. 试打包

### GitHub Actions

打开 **Actions → Windows portable release → Run workflow**，选择要验证的分支并运行。打开本次运行记录，在 **Artifacts** 下载 `feiyu-windows-x64`。先解压 Actions 的外层归档，再解压里面的 `Feiyu-windows-x64.zip`。

### 本地 Windows

使用 Windows x64、Git 和 Node.js 24，在仓库根目录执行以下命令。构建会联网下载官方组件，使用 Windows 自带的 `curl.exe` 和 `tar.exe`。

```powershell
git status --short
git log -1 --oneline
node release/build.mjs
```

[构建脚本](build.mjs)用 `git archive` 从当前 `HEAD` 提取管理器代码、示例配置、许可证、手册和测试。`release/` 中的脚本、模板与版本清单从当前工作目录读取。要验证未提交的管理器或手册改动，请先提交或在独立测试副本中创建本地提交。

### 验收清单

1. 确认**本次**构建成功。失败时，`local/release-output/` 可能仍有上次的产物。
2. 查看 `RELEASE.md` 中的版本和提交。检查 `Feiyu-windows-x64.zip` 的 SHA-256 与 `SHA256SUMS.txt` 一致。
3. 检查 ZIP 内只有一个 `Feiyu/` 顶层目录，包含启动和恢复脚本、内核、DLL、`runtime/node.exe`、依赖、`config.example.json`、`RUNBOOK.md`、许可证和内核源码。不得包含个人 `config.json`、自定义路由、订阅存储、备份或进程记录。
4. 查看测试日志。构建会先解压成品，验证内核与 Node.js 版本、检查示例配置，再用包内 Node.js 运行测试。干净环境会跳过依赖个人订阅的用例。测试文件和生成的证据只写入临时副本。
5. 在独立 Windows 环境完整解压便携包，双击 `start-manager.bat`，检查管理页、默认直连配置和退出流程。测试真实代理前确认端口空闲，避免影响日常使用的代理。

## 2. 发布正式版

**推送新版本标签会触发公开发布。** 先检查[最新版本](https://github.com/xukache/sing-box-local-manager/releases/latest)和[已有标签](https://github.com/xukache/sing-box-local-manager/tags)，确认新版本号更高且尚未使用。下例使用 `v1.0.1`，请按实际版本替换。

先取得远端最新提交，核对准备发布的代码和试打包结果。

```powershell
git fetch origin main --tags
git log -1 --oneline origin/main
```

确认后为该提交创建标签，只推送这一个标签。

```powershell
git tag v1.0.1 origin/main
git push origin refs/tags/v1.0.1
```

[工作流](../.github/workflows/release.yml)只允许新建的正式版标签进入发布任务。版本号由三段数字组成，各段不能带多余的前导零。`v1.0.1-rc.1` 等预发布标签不会发布正式版。

- `build` 使用只读仓库权限，在 Windows 上生成并验证便携包。
- `publish` 只在新标签推送且构建成功后运行。它使用内置的 `GITHUB_TOKEN` 和 `contents: write` 权限，核对校验文件、标签所指提交和版本顺序，再创建 Release。无需个人访问令牌。
- `RELEASE.md` 用作发布正文。用户在 **Assets** 下载 `Feiyu-windows-x64.zip` 和 `SHA256SUMS.txt`。

## 3. 发布后验证与故障处理

1. 查看运行记录，确认 `build` 与 `publish` 均成功。只有试打包时才预期 `publish` 显示 `skipped`。
2. 打开 [最新 Release](https://github.com/xukache/sing-box-local-manager/releases/latest)，确认版本和附件。再从 [README 的固定直链](https://github.com/xukache/sing-box-local-manager/releases/latest/download/Feiyu-windows-x64.zip) 下载一次，与该版的 `SHA256SUMS.txt` 比对。
3. 固定地址使用 `releases/latest/download/Feiyu-windows-x64.zip`。每个正式版都要保留这个文件名，README 会随 Latest 自动切换，无需机器人回写仓库。`v1.0.0` 额外保留了原带版本号的 ZIP，两个文件内容一致。

| 现象 | 处理 |
|---|---|
| 构建时下载或校验失败 | 对照日志确认失败的文件。网络中断可重跑原任务。哈希不一致时先核对上游版本和内容，不要跳过校验 |
| 发布任务跳过 | 检查触发事件和标签。手动运行或推送分支只会试打包。要重试已有发布任务，请从原标签推送的运行记录重跑 |
| 发布时提示标签、版本或权限错误 | 核对远端标签、构建提交、最新正式版和仓库对 Actions 的写权限限制。不要移动已发布的标签 |
| 上传中断 | 先检查 Releases 中是否已存在同标签的草稿或正式版，以及附件是否完整，再决定如何恢复。不要重复创建或覆盖已公开的版本 |
| 直链返回 404 | 检查 Latest 指向的版本是否已公开，以及 ZIP 文件名的拼写和大小写 |

## 4. 更新内核与随包文档

- 在 [versions.json](versions.json) 维护 sing-box 和 Node.js 版本及官方 Windows x64 压缩包的 SHA-256。内核还需核对对应源码 ZIP 的哈希、源码内 `.github/CRONET_GO_VERSION` 的提交和对应许可证哈希。更换组件时一并复核许可证与源码地址。
- [README.txt](README.txt) 是解压后的使用说明，[RELEASE.md](RELEASE.md) 是发布正文，[THIRD-PARTY.txt](THIRD-PARTY.txt) 列出组件与许可证。保留模板占位符，构建时由脚本填入实际版本、提交和校验值。
- [RUNBOOK.md](../RUNBOOK.md) 会原样放进便携包。写入站内链接时，请考虑包内没有完整的源码仓库。更新文档或组件后重新试打包，检查解压后的文件。
