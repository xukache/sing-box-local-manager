# AGENTS.md

Windows local manager (`Node.js ESM` + zero-build native web UI) wrapping sing-box for ordinary users (no admin, no TUN). See `release/versions.json` for the bundled kernel and Node.js versions.

## Context Pointers

- **UI layout, tokens, skins, icons, dialogs, subscription UX**: read `DESIGN.md` before editing `manager/public/*`.
- **Operations, startup, proxy recovery, port map, troubleshooting**: read `RUNBOOK.md`.
- **Portable builds and releases**: see `release/README.md`, `release/build.mjs` and `.github/workflows/release.yml`. Manual runs only build and test. Pushing a new stable version tag can publish a public Release.
- **Clash mapping boundaries**: inspect `docs/clash-compatibility-matrix.md` only when touching Clash import or legacy compatibility.

## Repository Layout & Module Boundaries

- **Root**: source launchers (`start-manager.bat`, `recover-proxy.bat`), `config.example.json` and project docs. Kernel binaries, `config.json` and `cache.db` are local files excluded from Git.
- **`release/`**: portable launchers, version pins, build script and document templates. The ZIP includes `runtime/node.exe`. The separate `manager/runtime/` directory holds per-installation state and is excluded from the ZIP.
- **`local/`** (gitignored): personal legacy backups, old import YAMLs, one-off tools (`clash2singbox`), and scratch artifacts.
- **`docs/`**: technical reference (`clash-compatibility-matrix.md`); generated test evidence (`docs/evidence/`) is gitignored.
- **`manager/`**: application package with layered source layout:
  - `launch.mjs`: 1-line compatibility shim for existing Windows Startup shortcuts (`SingBoxLocalManager.lnk`).
  - `src/server.mjs`: HTTP server, CSP & static whitelist.
  - `src/cli/`: entrypoints (`launch.mjs`, `recover.mjs`, `convert-clash-import.mjs`).
  - `src/core/`: kernel config (`config.mjs`), lifecycle (`controller.mjs`), process helper (`processes.mjs`).
  - `src/routing/`: presets (`presets.mjs`), policy store (`policy.mjs`), cross-sub composer (`composer.mjs`), health/speed scheduler (`scheduler.mjs`).
  - `src/subscriptions/`: subscription service, store, fetcher, parser, usage, Clash translator & sanitizer.
  - `src/platform/`: Windows adapters (`proxy.mjs` using pure `reg.exe`, `startup.mjs`, `bypass.mjs`, `notifier.mjs`) and PowerShell helpers (`windows-startup.ps1`, `windows-notify.ps1`).
  - `public/`: `index.html`, `styles/style.css`, `scripts/*.js`.
  - `test/`: `unit/*.test.mjs` (automated), `e2e/*.mjs` (browser/live scripts), `fixtures/`.

## Core Invariants & Gotchas

- **Live proxy protection**: `manager/runtime/instance.json` tracks a live background manager that may carry the user's active network. Keep automated tests isolated in temp directories with mocked `proxy` / `startup` adapters, and leave the user's running PID untouched unless explicitly asked to restart it.
- **Legacy test compatibility**: Existing unit tests spin up clean temp roots without `manager/routing-policy.json`. Keep `PolicyStore.load()` defaulting to `enabled: false` when that file is absent.
- **sing-box 1.14.x constraints**:
  - Ordinary-user mode forbids `tun` inbounds (`src/core/config.mjs` rejects them).
  - Compile custom auto-managed groups (`urltest`, `fallback` and `sticky`) as `selector` outbounds and drive periodic checks and hot-switches via Clash API in `manager/src/routing/scheduler.mjs`. The pinned kernel has no native `fallback` outbound type.
  - Validate config-generation changes with real `sing-box.exe check -c <file>`.
- **Windows shell & networking**:
  - PowerShell 5.1 ExecutionPolicy blocks `npm.ps1`; invoke `node` directly (`node --test --test-isolation=none test/unit/*.test.mjs` inside `manager/`).
  - Windows Hyper-V/WinNAT excluded port ranges return `false` on TCP connect probes yet fail `bind()` with `WSAEACCES`. Verify loopback ports with `portBindable()` before assigning dynamic inbounds (`subscription-in`, `speedtest-in`).
  - Write UTF-8 without BOM when generating JSON from PowerShell (`[System.Text.UTF8Encoding]::new($false)`), because `sing-box` rejects UTF-8 BOM.
  - Zero runtime compilation (`csc.exe` / `Add-Type -TypeDefinition` forbidden): `WindowsProxy` operates exclusively via Microsoft-signed `reg.exe` with atomic Node.js journal recovery (`proxy-recovery.json`), so enterprise XDR/EDR never flags dynamic `.NET` compilation.
- **Security, CSP & redaction**:
  - `manager/src/server.mjs` enforces `script-src 'self'` and a fixed static whitelist (`files` Map). Register every new asset under `manager/public/` in `files` and load scripts via `<script src="/..." defer>`.
  - Route errors and logs through `createRedactor(...)` so subscription URLs, passwords, UUIDs, Reality keys, and Clash API secrets never surface in UI, logs, or responses.
  - Keep user-local state untracked (`config.json`, `local/`, `manager/runtime/`, `manager/subscriptions/`, `manager/preferences.json`, `manager/browser-bypass.json`, `manager/routing-policy.json`).

## Verification Gate

Before concluding a change, run the applicable checks after the final edit:

1. Automated unit & kernel tests (inside `manager/`): `node --test --test-isolation=none test/unit/*.test.mjs` — every test green.
2. Syntax checks for modified scripts: `node --check <file>` for JS, and PowerShell AST parse (`[System.Management.Automation.Language.Parser]::ParseFile`) for `.ps1`.
3. UI changes (`manager/public/*`): verify zero console/page errors, zero horizontal overflow across desktop and mobile viewports, and token parity across multiple skins (including `classic` dark and `paper` light) per `DESIGN.md`.
