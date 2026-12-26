# 发布 Windows x64 便携版

[Windows portable release](https://github.com/xukache/sing-box-local-manager/actions/workflows/release.yml) 分开执行打包和发布。只有推送新的正式版标签时，发布任务才会获得 `contents: write` 权限。无需另配个人访问令牌。

## 试打包

在 GitHub 的 **Actions → Windows portable release → Run workflow** 选择分支运行，完成后从 **Artifacts** 下载 `feiyu-windows-x64`。推送到 `main` 的变更涉及 `release/` 或工作流文件时也会试打包。这两种方式都不会创建标签或发布 Release。

在本机使用 Windows x64、Git 和 Node.js 24，从仓库根目录执行以下命令。

```powershell
node release/build.mjs
```

管理器文件取自当前提交。需要测试的管理器代码应先提交。构建脚本会下载并校验官方组件，从锁文件安装依赖，在临时目录解压 ZIP 后检查配置并运行单元测试。全新环境会跳过依赖真实订阅的用例。测试通过后，便携包、校验文件和发布说明写入 `local/release-output/`。

## 发布正式版

确认要发布的提交已推送到 `main`。以下以 `v1.0.1` 为例，执行前请替换为比当前正式版更高的版本号。**推送标签后会自动公开发布。**

```powershell
git switch main
git pull --ff-only origin main
git log -1 --oneline
git tag v1.0.1
git push origin refs/tags/v1.0.1
```

只接受 `vX.Y.Z` 形式的正式版本号。请勿移动或复用已发布的标签。若上传中断，先检查 GitHub Releases 中是否留下未完成的草稿。

- [固定下载链接](https://github.com/xukache/sing-box-local-manager/releases/latest/download/Feiyu-windows-x64.zip) 始终按最新正式版查找 `Feiyu-windows-x64.zip`。手工发布时也请保留这个文件名。
- 历史版本可以从[所有版本](https://github.com/xukache/sing-box-local-manager/releases)选择。每个正式版在附件中提供 `SHA256SUMS.txt`。
- 更新内核或 Node.js 时，同步修改 [versions.json](versions.json) 的版本和官方 Windows x64 压缩包 SHA-256。内核还需核对源码 ZIP 的 SHA-256、源码中 `.github/CRONET_GO_VERSION` 的提交及对应许可证的 SHA-256。校验失败会中止打包。发布前先试打包并复核许可文件。
