import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { rm, open, mkdir, appendFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { discover, configuration, runtimeConfig, createRedactor, readJson, writeJson, rootDirectory } from './config.mjs';
import { SubscriptionStore, conflict } from '../subscriptions/store.mjs';
import { Subscriptions } from '../subscriptions/service.mjs';
import { downloadSubscription } from '../subscriptions/fetch.mjs';
import { isolateCache, seedSubscriptionCache } from '../subscriptions/config.mjs';
import { beginRestart, clearOldRestarts, finishRestart, readRestart, recoverRestart } from '../platform/proxy-restart.mjs';
import { WindowsProxy } from '../platform/proxy.mjs';
import { executeFile, tailFile } from './processes.mjs';
import { loadBrowserBypass, normalizeBypassDomains } from '../platform/bypass.mjs';
import { WindowsStartup } from '../platform/startup.mjs';
import { PRESET_CATALOG } from '../routing/presets.mjs';
import { PolicyStore, normalizePolicy } from '../routing/policy.mjs';
import { composePolicyConfig, groupOutboundTag, testRouteMatch } from '../routing/composer.mjs';
import { GroupScheduler } from '../routing/scheduler.mjs';
import { WindowsNotifier } from '../platform/notifier.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const LOG_LIMIT = 600;
const LOG_FILE_LIMIT = 5 * 1024 * 1024;
const IMPORTANT_LEVELS = new Set(['WARN', 'ERROR', 'FATAL']);
const JOB_LABELS = { import: '订阅导入', update: '重新导入', refresh: '用量刷新', activate: '订阅切换' };
export function portOpen(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const finish = value => { socket.destroy(); resolve(value); };
    socket.setTimeout(400);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}
function portBindable(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, '127.0.0.1');
  });
}

export class Controller {
  constructor(options = {}) {
    this.root = options.root ?? rootDirectory;
    this.runtimeDirectory = path.join(this.root, 'manager', 'runtime');
    this.runtimePath = path.join(this.runtimeDirectory, 'config.json');
    this.preferencesPath = path.join(this.root, 'manager', 'preferences.json');
    this.proxy = options.proxy ?? new WindowsProxy(this.runtimeDirectory);
    this.restartTicket = null;
    this.guard = options.guard;
    this.startup = options.startup ?? new WindowsStartup(this.root);
    this.bypassPath = path.join(this.root, 'manager', 'browser-bypass.json');
    this.execute = options.execute ?? executeFile;
    this.spawn = options.spawn ?? spawn;
    this.probe = options.probe ?? portOpen;
    this.readyTimeout = options.readyTimeout ?? 90000;
    this.phase = 'stopped';
    this.child = null;
    this.lastError = '';
    this.proxyWarning = '';
    this.version = '';
    this.logs = [];
    this.logId = 0;
    this.logPath = path.join(this.runtimeDirectory, 'controller.log');
    this.logQueue = [];
    this.logTimer = null;
    this.logFlushing = null;
    this.redact = String;
    this.lock = Promise.resolve();
    this.runtimeInfo = { proxies: {}, mode: 'rule' };
    this.measurements = new Map();
    this.measurement = { running: false, total: 0, done: 0 };
    this.subscriptionOptions = options.subscriptions ?? {};
    this.subscriptionPort = 0;
    this.speedtestPort = 0;
    this.operations = [];
    this.generation = 0;
    this.stateSequence = 0;
    this.switchJournal = path.join(this.runtimeDirectory, 'subscription-switch.json');
    this.policyStore = new PolicyStore(this.root, options.policyStore);
    this.policy = null;
    this.activePool = null;
    this.resolvedGroups = new Map();
    this.notifier = options.notifier ?? new WindowsNotifier();
    this.scheduler = new GroupScheduler({
      getPolicy: () => this.policy,
      getResolvedGroups: () => this.resolvedGroups,
      getPool: () => this.activePool,
      getMeasurements: () => this.measurements,
      getSpeedtestPort: () => (this.phase === 'running' ? this.speedtestPort : 0),
      clash: (route, method, body) => this.clash(route, method, body),
      measureDownload: options.measureDownload,
      exclusive: action => this.exclusive(action),
      recentAiErrors: () => this.logs.some(entry => entry.level === 'ERROR'
        && Date.parse(entry.time) > Date.now() - 30_000 && /\b(chatgpt|openai)\.com\b/i.test(entry.message)),
      persistSticky: async (group, key) => {
        const previous = group.selected;
        group.selected = key;
        try {
          await this.policyStore.save(this.policy, this.store.data.items.map(item => item.id));
          this.refreshedAt = 0;
        } catch (error) {
          group.selected = previous;
          throw error;
        }
      },
      onNodeDelay: (tag, delayMs, error) => {
        if (this.phase === 'running') this.measurements.set(tag, { delay: delayMs, error });
      },
      onLog: (level, text) => this.log(level, text),
      onNotify: (title, message) => this.notifier.send(title, message).catch(() => {}),
      onGroupSelected: async (groupId, memberKey) => {
        if (!this.policy?.enabled) return;
        const target = this.policy.groups.find(item => item.id === groupId);
        if (!target || target.selected === memberKey) return;
        target.selected = memberKey;
        await this.policyStore.save(this.policy, this.store.data.items.map(item => item.id)).catch(() => {});
        this.refreshedAt = 0;
      },
    });
  }
  async init(restartId) {
    await this.prepareLogFile();
    this.config = await discover(this.root);
    this.redact = createRedactor(this.config.source);
    this.preferences = await readJson(this.preferencesPath, { mode: 'rule', selection: null, systemProxy: this.config.metadata.defaultSystemProxy });
    if (!['rule', 'global', 'direct'].includes(this.preferences.mode)) this.preferences.mode = 'rule';
    this.preferences.systemProxy = Boolean(this.preferences.systemProxy);
    this.preferences.autoStart = Boolean(this.preferences.autoStart);
    this.base = this.config;
    this.store = await new SubscriptionStore(this.root, this.subscriptionOptions.store).init(this.base, this.preferences);
    this.subscriptions = new Subscriptions(this.store, this.base, {
      execute: this.execute,
      ...this.subscriptionOptions,
      download: this.subscriptionOptions.download ?? ((url, options = {}) => downloadSubscription(url, { proxy: this.phase === 'running' && this.subscriptionPort ? `http://127.0.0.1:${this.subscriptionPort}` : null, ...options })),
      guard: () => this.assertNotSwitching(),
      log: (level, text) => this.log(level, text),
    });
    this.policy = await this.policyStore.load(this.store.data.items.map(item => item.id));
    this.config = await this.activeConfig();
    this.preferences.selection = this.effectiveSelection(this.store.data.selectedSubscriptionId, this.config);
    this.redact = createRedactor({ old: this.base.source, current: this.config.source }, this.store.data.items.map(item => item.sourceUrl).filter(Boolean));
    const bypass = await loadBrowserBypass(this.root);
    this.bypassDomains = bypass ? bypass.split(';') : [];
    if (restartId) {
      this.restartTicket = await readRestart(this.runtimeDirectory, restartId);
      if (!this.restartTicket) {
        await finishRestart(this.runtimeDirectory, restartId);
        throw new Error('代理交接已过期，未重新接管系统代理。');
      }
    } else {
      await clearOldRestarts(this.runtimeDirectory);
    }
    this.startupState = await this.startup.status();
    if (!this.restartTicket) {
      try {
        const result = await this.proxy.restore();
        if (result.restored) this.log('INFO', '已恢复上次运行遗留的系统代理设置。');
        if (result.conflict) this.log('WARN', '系统代理已被其他软件修改，保留当前设置。');
      } catch (error) { this.lastError = this.redact(error.message); this.log('ERROR', this.lastError); }
    }
    const interrupted = await readJson(this.switchJournal, null);
    if (interrupted) {
      this.log('WARN', '检测到中断的订阅切换，已按持久化选用记录恢复配置；代理等待启动。');
      await rm(this.switchJournal, { force: true });
    }
    return this;
  }
  assertNotSwitching() {
    if (this.switching) throw conflict('正在切换订阅，请等待操作完成。');
  }
  exclusive(action, internal = false) {
    if (!internal && this.switching) return Promise.reject(conflict('正在切换订阅，请等待操作完成。'));
    const result = this.lock.then(action);
    this.lock = result.catch(() => {});
    return result;
  }
  async prepareLogFile() {
    try {
      await mkdir(this.runtimeDirectory, { recursive: true });
      try {
        if ((await stat(this.logPath)).size > LOG_FILE_LIMIT) {
          await rm(`${this.logPath}.1`, { force: true });
          await rename(this.logPath, `${this.logPath}.1`);
        }
      } catch {}
      await appendFile(this.logPath, `=== ${new Date().toISOString()} 管理器启动 ===\n`, { mode: 0o600 });
    } catch { this.logPath = ''; }
  }
  log(level, text) {
    const message = this.redact(text).slice(0, 3000);
    const entry = { id: ++this.logId, time: new Date().toISOString(), level, message };
    this.logs.push(entry);
    this.trimLogs();
    this.queueLog(entry);
  }
  trimLogs() {
    let info = 0, important = 0;
    for (const entry of this.logs) {
      if (IMPORTANT_LEVELS.has(entry.level)) important++;
      else info++;
    }
    for (let index = 0; info > LOG_LIMIT && index < this.logs.length;) {
      if (IMPORTANT_LEVELS.has(this.logs[index].level)) { index++; continue; }
      this.logs.splice(index, 1); info--;
    }
    for (let index = 0; important > LOG_LIMIT && index < this.logs.length;) {
      if (!IMPORTANT_LEVELS.has(this.logs[index].level)) { index++; continue; }
      this.logs.splice(index, 1); important--;
    }
  }
  queueLog(entry) {
    if (!this.logPath) return;
    this.logQueue.push(`${entry.time} ${entry.level} ${entry.message.replace(/\r?\n/g, '\n    ')}\n`);
    if (this.logQueue.length >= 64) { void this.flushLogs(); return; }
    if (this.logTimer) return;
    this.logTimer = setTimeout(() => { this.logTimer = null; void this.flushLogs(); }, 250);
    this.logTimer.unref?.();
  }
  async flushLogs() {
    if (this.logTimer) { clearTimeout(this.logTimer); this.logTimer = null; }
    if (this.logFlushing) { await this.logFlushing; if (this.logQueue.length) return this.flushLogs(); return; }
    if (!this.logPath || !this.logQueue.length) return;
    const text = this.logQueue.join('');
    this.logQueue = [];
    this.logFlushing = appendFile(this.logPath, text, { mode: 0o600 }).catch(() => {}).finally(() => { this.logFlushing = null; });
    await this.logFlushing;
    if (this.logQueue.length) await this.flushLogs();
  }
  async clash(route, method = 'GET', body) {
    const port = this.config.metadata.controllerPort;
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method, headers: { Authorization: `Bearer ${this.secret}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(route.includes('/delay?') ? 7500 : 3000),
    });
    if (!response.ok) throw new Error(`Clash API 请求失败（HTTP ${response.status}）。`);
    if (response.status === 204) return {};
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  }
  async refresh(force = false) {
    if (this.phase !== 'running') return;
    if (!force && Date.now() - (this.refreshedAt ?? 0) < 2000) return;
    if (this.refreshing) return this.refreshing;
    const generation = this.generation;
    const request = (async () => {
      try {
        const [proxies, configs] = await Promise.all([this.clash('/proxies'), this.clash('/configs')]);
        if (generation !== this.generation || this.phase !== 'running') return;
        this.runtimeInfo = { proxies: proxies.proxies ?? {}, mode: String(configs.mode ?? this.preferences.mode).toLowerCase() };
        this.apiAvailable = true;
        this.apiError = '';
      } catch (error) { if (generation === this.generation) { this.apiAvailable = false; this.apiError = this.redact(error.message); } }
      if (generation === this.generation) this.refreshedAt = Date.now();
    })().finally(() => { if (this.refreshing === request) this.refreshing = null; });
    this.refreshing = request;
    return request;
  }
  async state() {
    const extra = () => ({ sequence: ++this.stateSequence, selectedSubscriptionId: this.store.data.selectedSubscriptionId, runningSubscriptionId: this.phase === 'running' ? this.runningSubscriptionId ?? null : null, subscriptions: this.subscriptions.list(), operation: this.switchOperation ?? null, operations: this.operations.map(({ promise, ...item }) => ({ ...item })) });
    if (this.switching && this.switchView) return { ...this.switchView, phase: this.phase, pid: this.child?.pid ?? null, currentNode: this.runningSubscriptionId === this.switchView.selectedSubscriptionId ? this.switchView.currentNode : null, nodes: this.switchView.nodes.map(node => ({ ...node, current: node.current && this.runningSubscriptionId === this.switchView.selectedSubscriptionId })), apiAvailable: Boolean(this.apiAvailable), ...extra() };
    await this.refresh();
    const proxy = await this.proxy.status();
    const metadata = this.config.metadata;
    const selected = this.phase === 'running'
      ? this.runtimeInfo.proxies[metadata.selector]?.now
      : this.preferences.selection ?? metadata.groups.find(group => group.name === metadata.selector)?.default;
    const resolved = resolveSelection(selected, this.config.source.outbounds, this.runtimeInfo.proxies);
    const isAutomatic = resolved.automatic;
    const actual = resolved.leaf;
    const schedulerSnapshot = this.scheduler.snapshot();
    const policyEnabled = Boolean(this.policy?.enabled);
    const enabledSubIds = policyEnabled ? [...this.policy.enabledSubscriptionIds] : [this.store.data.selectedSubscriptionId];
    const pool = this.activePool;
    const customGroups = policyEnabled ? this.policy.groups.map(group => {
      const tag = groupOutboundTag(group.id, this.policy.defaultGroupId);
      const members = (this.resolvedGroups.get(group.id) ?? []).map(member => {
        const measured = this.measurements.get(member.outboundTag);
        const bw = schedulerSnapshot.bandwidth[member.outboundTag] ?? null;
        return {
          ...member,
          delay: measured?.delay ?? null,
          tested: Boolean(measured),
          error: measured?.error ?? null,
          bandwidth: bw,
        };
      });
      const currentTag = this.phase === 'running'
        ? this.runtimeInfo.proxies[tag]?.now ?? null
        : (members.find(m => m.key === group.selected || m.outboundTag === group.selected)?.outboundTag ?? members[0]?.outboundTag ?? null);
      const resolvedLeaf = currentTag ? resolveSelection(currentTag, this.config.source.outbounds, this.runtimeInfo.proxies).leaf : null;
      return {
        ...group,
        outboundTag: tag,
        isDefault: group.id === this.policy.defaultGroupId,
        members,
        memberCount: members.length,
        currentTag,
        currentLeaf: resolvedLeaf,
        status: schedulerSnapshot.groupStatus[group.id] ?? { groupId: group.id, checking: false, lastCheckAt: null, nextCheckAt: null, lastError: null, lastSwitchAt: null },
      };
    }) : [];
    const pooledNodes = policyEnabled && pool ? pool.pooled.map(node => {
      const measured = this.measurements.get(node.outboundTag);
      const bw = schedulerSnapshot.bandwidth[node.outboundTag] ?? null;
      return {
        key: node.key,
        name: node.outboundTag,
        rawTag: node.rawTag,
        type: node.type,
        subscriptionId: node.subscriptionId,
        subscriptionName: node.subscriptionName,
        exhausted: node.exhausted,
        isInfo: node.isInfo,
        delay: measured?.delay ?? null,
        tested: Boolean(measured),
        error: measured?.error ?? null,
        bandwidth: bw,
      };
    }) : [];
    return {
      phase: this.phase, pid: this.child?.pid ?? null, startedAt: this.startedAt ?? null,
      lastError: this.lastError, proxyWarning: this.proxyWarning, apiAvailable: Boolean(this.apiAvailable), apiError: this.apiError ?? '',
      version: this.version, metadata, proxy: { available: proxy.available, writable: proxy.writable, owned: proxy.owned, enabled: proxy.enabled, recoveryPending: proxy.recoveryPending, error: proxy.error ? this.redact(proxy.error) : undefined }, desiredProxy: this.preferences.systemProxy,
      mode: this.phase === 'running' ? this.runtimeInfo.mode : this.preferences.mode,
      selection: selected ?? null, automaticSelected: isAutomatic,
      groupSelections: Object.fromEntries(metadata.groups.map(group => [group.name, this.phase === 'running' ? this.runtimeInfo.proxies[group.name]?.now ?? null : this.store.get().groupSelections?.[group.name] ?? (group.name === metadata.selector ? selected : group.default ?? group.members[0])])),
      currentNode: this.phase === 'running' ? (actual ?? null) : null,
      measurement: { ...this.measurement },
      startup: { ...this.startupState, autoStart: this.preferences.autoStart },
      bypassDomains: [...this.bypassDomains],
      policy: this.policy ? structuredClone(this.policy) : null,
      presets: PRESET_CATALOG.map(({ id, name, description, domain_suffix, ip_cidr }) => ({ id, name, description, domainCount: domain_suffix.length, ipCount: ip_cidr.length })),
      enabledSubscriptionIds: enabledSubIds,
      customGroups,
      pooledNodes,
      scheduler: schedulerSnapshot,
      ...extra(),
      nodes: metadata.nodes.map(node => {
        const history = this.runtimeInfo.proxies[node.name]?.history ?? [];
        const latest = history.at(-1);
        const measured = this.measurements.get(node.name);
        const ms = measured ? measured.delay : (latest?.delay > 0 ? latest.delay : null);
        const poolEntry = policyEnabled ? pool?.byTag.get(node.name) : null;
        const bw = schedulerSnapshot.bandwidth[node.name] ?? null;
        return {
          ...node,
          rawTag: poolEntry?.rawTag ?? node.name,
          key: poolEntry?.key ?? null,
          subscriptionId: poolEntry?.subscriptionId ?? null,
          subscriptionName: poolEntry?.subscriptionName ?? null,
          exhausted: poolEntry?.exhausted ?? false,
          isInfo: poolEntry?.isInfo ?? false,
          bandwidth: bw,
          delay: ms, tested: Boolean(measured || latest), error: measured ? measured.error : (latest && latest.delay === 0 ? '检测超时或失败' : null), selected: selected === node.name, current: actual === node.name && this.phase === 'running', selectable: metadata.members.includes(node.name),
        };
      }),
    };
  }
  start() { return this.exclusive(() => this.startInternal()); }
  async subscriptionConfig(id = this.store.data.selectedSubscriptionId) {
    const value = await this.store.loadConfig(id);
    return configuration(isolateCache(value.source, this.root, id), { executable: value.executable, sourcePath: value.sourcePath });
  }
  async activeConfig(subscriptionId = this.store.data.selectedSubscriptionId, policy = this.policy) {
    if (!policy?.enabled) {
      this.activePool = null;
      this.resolvedGroups = new Map();
      return this.subscriptionConfig(subscriptionId);
    }
    const itemsById = new Map(this.store.data.items.map(item => [item.id, item]));
    let enabledIds = (policy.enabledSubscriptionIds ?? []).filter(id => itemsById.has(id));
    if (!enabledIds.length && itemsById.has(subscriptionId)) enabledIds = [subscriptionId];
    if (!enabledIds.length && this.store.data.items.length) enabledIds = [this.store.data.items[0].id];
    const enabledSubs = enabledIds.map(id => itemsById.get(id));
    const configById = new Map();
    for (const sub of enabledSubs) {
      configById.set(sub.id, await this.store.loadConfig(sub.id));
    }
    const composed = composePolicyConfig(this.base.source, policy, enabledSubs, configById, {
      executable: this.base.executable,
      sourcePath: this.policyStore.file,
    });
    this.activePool = composed.pool;
    this.resolvedGroups = composed.resolvedGroups;
    return composed;
  }
  async startInternal(subscriptionId = this.store.data.selectedSubscriptionId) {
    if (this.phase === 'running' && this.child) return;
    if (this.child) throw new Error('上一次代理进程尚未退出，请先停止代理。');
    this.phase = 'starting'; this.lastError = ''; this.proxyWarning = ''; this.apiAvailable = false;
    try {
      this.checkRestartDeadline();
      this.config = await this.activeConfig(subscriptionId);
      this.preferences.selection = this.effectiveSelection(subscriptionId, this.config);
      this.redact = createRedactor({ old: this.base.source, current: this.config.source }, this.store.data.items.map(item => item.sourceUrl).filter(Boolean));
      this.generation++; this.refreshing = null; this.refreshedAt = 0;
      this.measurement = { running: false, total: 0, done: 0 };
      await mkdir(path.join(this.root, 'manager', 'subscriptions', 'cache'), { recursive: true });
      if (!this.policy?.enabled || this.policy.defaultPolicy === 'proxy') {
        if (await seedSubscriptionCache(this.config.source, this.root, subscriptionId)) this.log('INFO', '已复用公共规则集缓存，跳过启动期远程下载。');
      }
      this.secret = randomBytes(32).toString('hex');
      const redactSource = this.redact;
      this.redact = text => redactSource(text).split(this.secret).join('[REDACTED]');
      const ports = [...new Set([...this.config.metadata.inbounds.map(item => item.port), this.config.metadata.controllerPort])];
      for (const port of ports) {
        if (await this.probe(port)) throw new Error(`端口 ${port} 已被占用，请先退出命令行中运行的 sing-box 或其他占用程序。`);
      }
      if (!this.restartTicket) await this.proxy.restore();
      else this.checkRestartDeadline();
      const isFreeLocalPort = async port => !(await this.probe(port)) && (this.probe !== portOpen || await portBindable(port));
      let subscriptionPort = 0;
      for (let port = this.config.metadata.httpPort + 1; port <= Math.min(65535, this.config.metadata.httpPort + 40) && !subscriptionPort; port++) {
        if (!ports.includes(port) && await isFreeLocalPort(port)) subscriptionPort = port;
      }
      if (!subscriptionPort && this.probe === portOpen) {
        const ephemeral = net.createServer();
        subscriptionPort = await new Promise((resolve, reject) => {
          ephemeral.once('error', reject);
          ephemeral.listen(0, '127.0.0.1', () => { const p = ephemeral.address().port; ephemeral.close(() => resolve(p)); });
        });
      }
      if (!subscriptionPort) throw new Error('没有可用的本地端口用于订阅下载。');
      this.subscriptionPort = subscriptionPort;
      let speedtestPort = 0;
      if (this.policy?.enabled) {
        for (let port = subscriptionPort + 1; port <= Math.min(65535, subscriptionPort + 40) && !speedtestPort; port++) {
          if (!ports.includes(port) && port !== subscriptionPort && await isFreeLocalPort(port)) speedtestPort = port;
        }
        if (!speedtestPort && this.probe === portOpen) {
          const ephemeral = net.createServer();
          speedtestPort = await new Promise((resolve, reject) => {
            ephemeral.once('error', reject);
            ephemeral.listen(0, '127.0.0.1', () => { const p = ephemeral.address().port; ephemeral.close(() => resolve(p)); });
          });
        }
      }
      this.speedtestPort = speedtestPort;
      await writeJson(this.runtimePath, runtimeConfig(this.config.source, this.root, this.secret, { subscriptionPort, speedtestPort }));
      this.checkRestartDeadline();
      this.log('INFO', '正在检查配置并启动 sing-box。');
      try {
        const result = await this.execute(this.config.executable, ['check', '-c', this.runtimePath], { cwd: this.root, windowsHide: true, timeout: 20000, maxBuffer: 2 * 1024 * 1024 });
        if (result.stderr?.trim()) this.log('WARN', result.stderr.trim());
      } catch (error) { throw new Error(`配置检查失败：${this.redact(error.stderr || error.stdout || error.message)}`); }
      this.checkRestartDeadline();
      this.runtimeInfo = { proxies: {}, mode: this.preferences.mode };
      this.measurements.clear();
      const outputPath = path.join(this.runtimeDirectory, 'sing-box.log');
      const output = await open(outputPath, 'w', 0o600);
      let child;
      this.spawnError = null;
      try {
        child = this.spawn(this.config.executable, ['run', '-c', this.runtimePath], { cwd: this.root, windowsHide: true, stdio: ['ignore', output.fd, output.fd] });
        this.child = child;
        this.exitPromise = new Promise(resolve => { child.once('close', (code, signal) => { resolve({ code, signal }); }); });
        child.once('error', error => { this.log('ERROR', error.message); this.spawnError = error; });
      }
      finally { await output.close(); }
      const receiveLine = line => {
          const clean = this.redact(line);
          this.log(/FATAL|ERROR/i.test(clean) ? 'ERROR' : /WARN/i.test(clean) ? 'WARN' : /DEBUG|TRACE/i.test(clean) ? 'DEBUG' : 'INFO', clean);
          if (/FATAL/i.test(clean)) this.lastError = clean;
      };
      this.tail = await tailFile(outputPath, receiveLine);
      for (const stream of [child.stdout, child.stderr]) {
        if (!stream) continue;
        createInterface({ input: stream }).on('line', receiveLine);
      }
      child.once('close', (code, signal) => {
        if (this.child !== child || this.phase === 'stopping' || this.phase === 'starting') return;
        this.scheduler.stop();
        this.child = null; this.phase = 'error'; this.apiAvailable = false;
        this.lastError = this.lastError || `sing-box 意外退出（${code ?? signal ?? '未知原因'}）。`;
        this.log('ERROR', this.lastError);
        void this.exclusive(async () => {
          await this.tail?.close(); this.tail = null;
          try { await this.proxy.restore(); }
          catch (error) { this.lastError += ` ${this.redact(error.message)}`; this.log('ERROR', error.message); }
          await rm(this.runtimePath, { force: true });
        }, true).catch(error => { this.log('ERROR', `退出清理失败：${error.message}`); });
      });
      const deadline = Math.min(Date.now() + this.readyTimeout, this.restartTicket?.deadline ?? Infinity);
      let ready = false;
      while (Date.now() < deadline) {
        if (this.spawnError) throw this.spawnError;
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(this.lastError || 'sing-box 在启动期间退出，请查看日志。');
        try {
          const version = await this.clash('/version');
          if ((await Promise.all(this.config.metadata.inbounds.map(item => this.probe(item.port)))).every(Boolean)) {
            this.version = String(version.version ?? '').replace(/^sing-box\s+/i, ''); ready = true; break;
          }
        } catch {}
        await delay(200);
      }
      this.checkRestartDeadline();
      if (!ready) throw new Error('启动超过 90 秒仍未就绪，请查看日志中的规则下载或端口错误。');
      await this.clash('/configs', 'PATCH', { mode: this.preferences.mode });
      if (this.policy?.enabled) {
        for (const group of this.policy.groups) {
          const tag = groupOutboundTag(group.id, this.policy.defaultGroupId);
          const members = this.resolvedGroups.get(group.id) ?? [];
          const picked = group.selected ? members.find(m => m.key === group.selected || m.outboundTag === group.selected) : null;
          if (picked) {
            await this.clash(`/proxies/${encodeURIComponent(tag)}`, 'PUT', { name: picked.outboundTag }).catch(() => {});
          }
        }
      } else {
        if (this.preferences.selection && this.config.metadata.members.includes(this.preferences.selection)) {
          await this.clash(`/proxies/${encodeURIComponent(this.config.metadata.selector)}`, 'PUT', { name: this.preferences.selection });
        }
        for (const group of this.config.metadata.groups) {
          const selected = this.store.get(subscriptionId).groupSelections?.[group.name];
          if (group.name !== this.config.metadata.selector && group.members.includes(selected)) {
            const route = `/proxies/${encodeURIComponent(group.name)}`;
            await this.clash(route, 'PUT', { name: selected });
            if ((await this.clash(route)).now !== selected) throw new Error('代理组恢复后未能读回确认。');
          }
        }
      }
      if (child.exitCode !== null || child.signalCode !== null || this.spawnError) throw new Error('内核在就绪确认前退出。');
      if (this.restartTicket) await this.completeRestart();
      else if (this.preferences.systemProxy) await this.enableSystemProxy();
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('内核在系统代理确认时退出。');
      this.startedAt = Date.now(); this.phase = 'running'; this.apiAvailable = true; this.runningSubscriptionId = subscriptionId;
      this.refreshedAt = 0; await this.refresh(true);
      if (this.policy?.enabled) this.scheduler.start();
      this.log('INFO', 'sing-box 已就绪。');
    } catch (error) {
      const detail = this.redact(error.message);
      try { await this.stopInternal(); } catch (cleanup) { this.lastError = `${detail}；${this.redact(cleanup.message)}`; }
      this.phase = 'error'; this.lastError ||= detail;
      this.log('ERROR', this.lastError);
      throw new Error(this.lastError);
    }
  }
  stop() { return this.exclusive(() => this.stopInternal()); }
  async enableSystemProxy() {
    try {
      await this.proxy.enable(this.config.metadata.httpPort, this.bypassDomains);
      this.proxyWarning = '';
      return true;
    } catch (error) {
      // Continue only after any partial settings change has been recovered.
      await this.proxy.restore();
      this.proxyWarning = `系统代理未能自动设置，本地代理服务仍可使用（HTTP 127.0.0.1:${this.config.metadata.httpPort}）。${this.redact(error.message)}`;
      this.log('WARN', this.proxyWarning);
      return false;
    }
  }
  checkRestartDeadline() {
    if (this.restartTicket && Date.now() >= this.restartTicket.deadline) {
      throw new Error('重启超过 15 秒，已触发系统代理恢复保护。');
    }
  }

  async completeRestart() {
    const ticket = this.restartTicket;
    this.checkRestartDeadline();
    const owned = await this.proxy.ownsPort(ticket.port);
    this.checkRestartDeadline();
    if (!owned || !this.preferences.systemProxy || this.config.metadata.httpPort !== ticket.port) {
      const result = await this.restoreAfterStop();
      if (!owned || result?.conflict) {
        this.proxyWarning = '交接期间系统代理已变化，保留外部设置。';
        this.log('WARN', this.proxyWarning);
      } else if (this.preferences.systemProxy) await this.enableSystemProxy();
      return;
    }
    if (!await finishRestart(this.runtimeDirectory, ticket.id)) {
      throw new Error('重启交接已过期，系统代理恢复保护已触发。');
    }
    this.restartTicket = null;
    this.log('INFO', '已确认本地代理端口就绪，沿用原系统代理设置。');
  }

  async restoreAfterStop() {
    const ticket = this.restartTicket;
    this.restartTicket = null;
    if (ticket) {
      const result = await recoverRestart(this.runtimeDirectory, ticket.id, this.proxy);
      if (result) return result;
    }
    return this.proxy.restore();
  }

  async stopForRestart() {
    const port = this.config.metadata.httpPort;
    if (this.phase === 'running' && this.preferences.systemProxy && this.proxy.ownsPort) {
      if (!await this.proxy.ownsPort(port)) {
        throw conflict('当前系统代理不属于本管理器，已保留现有连接。请先确认系统代理设置。');
      }
      this.restartTicket = await beginRestart(this.runtimeDirectory, port, this.guard);
    }
    try {
      await this.stopInternal(Boolean(this.restartTicket));
      this.checkRestartDeadline();
      return this.restartTicket?.id;
    } catch (error) {
      if (this.restartTicket) await this.restoreAfterStop();
      throw error;
    }
  }

  async restartInternal(subscriptionId, onStopped) {
    await this.stopForRestart();
    try {
      onStopped?.();
      await this.startInternal(subscriptionId);
    } catch (error) {
      if (this.restartTicket) await this.restoreAfterStop();
      throw error;
    }
  }

  async stopInternal(keepProxy = false) {
    this.scheduler.stop();
    this.speedtestPort = 0;
    this.phase = 'stopping'; this.apiAvailable = false;
    this.generation++; this.refreshing = null;
    const child = this.child;
    let stopError;
    if (child) {
      let timeout;
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await Promise.race([this.exitPromise, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('进程未能退出，请查看系统中的进程状态。')), 8000); })]);
        if (this.child === child) this.child = null;
      } catch (error) { stopError = error; }
      finally { clearTimeout(timeout); }
    }
    if (this.tail && !this.child) {
      try { await this.tail.close(); } catch (error) { stopError ??= error; }
      this.tail = null;
    }
    if (!keepProxy) {
      try {
        const result = await this.restoreAfterStop();
        if (result.conflict) this.log('WARN', '系统代理已被外部修改，未覆盖当前设置。');
      } catch (error) { stopError ??= error; }
    }
    this.startedAt = null;
    if (!this.child) this.runningSubscriptionId = null;
    if (!this.child) await rm(this.runtimePath, { force: true });
    if (stopError) { this.phase = 'error'; this.lastError = this.redact(stopError.message); throw stopError; }
    this.phase = 'stopped'; this.lastError = ''; this.proxyWarning = '';
    this.log('INFO', keepProxy ? '内核重启中，暂时保留系统代理，15 秒超时保护已启动。' : '代理已停止，系统代理恢复操作已完成。');
  }
  restart() { return this.exclusive(() => this.restartInternal()); }
  prepareUpgrade() { return this.exclusive(() => this.stopForRestart()); }
  setProxy(enabled) {
    return this.exclusive(async () => {
      if (this.phase === 'running' && enabled) {
        if (!await this.enableSystemProxy()) throw new Error(this.proxyWarning);
      }
      else if (!enabled) await this.proxy.restore();
      this.preferences.systemProxy = enabled;
      await writeJson(this.preferencesPath, this.preferences);
      this.proxyWarning = '';
    });
  }
  setStartup(enabled) {
    return this.exclusive(async () => {
      const previous = await this.startup.status();
      if (!previous.available) throw new Error(previous.error);
      this.startupState = await this.startup.set(enabled);
      const preferences = { ...this.preferences, autoStart: enabled };
      try { await writeJson(this.preferencesPath, preferences); }
      catch (error) {
        try { this.startupState = await this.startup.set(previous.enabled); }
        catch (rollback) { throw new Error(`${error.message}；${rollback.message}`); }
        throw error;
      }
      this.preferences = preferences;
    });
  }
  setBypass(entries) {
    return this.exclusive(async () => {
      const domains = normalizeBypassDomains(entries);
      const previous = this.bypassDomains;
      const apply = this.phase === 'running' && this.preferences.systemProxy;
      try {
        if (apply) await this.proxy.enable(this.config.metadata.httpPort, domains);
        await writeJson(this.bypassPath, { domains });
      } catch (error) {
        if (apply) {
          try { await this.proxy.enable(this.config.metadata.httpPort, previous); }
          catch (rollback) {
            this.proxyWarning = `直连规则未能应用：${this.redact(rollback.message)}`;
            this.log('ERROR', this.proxyWarning);
            throw new Error(`${error.message}；${this.proxyWarning}`);
          }
        }
        throw error;
      }
      this.bypassDomains = domains;
      if (apply) this.proxyWarning = '';
      this.log('INFO', `直连域名已保存（${domains.length} 项）${apply ? '，系统代理已更新。' : '。'}`);
    });
  }
  restoreProxy() { return this.exclusive(async () => { const result = await this.proxy.restore(); this.lastError = ''; if (!this.child && this.phase === 'error') this.phase = 'stopped'; this.log(result.conflict ? 'WARN' : 'INFO', result.conflict ? '已保留外部修改的系统代理。' : '系统代理恢复操作已完成。'); }); }
  setMode(mode) {
    return this.exclusive(async () => {
      if (!['rule', 'global', 'direct'].includes(mode)) throw new Error('无效的代理模式。');
      if (this.phase === 'running') {
        await this.clash('/configs', 'PATCH', { mode });
        const result = await this.clash('/configs');
        if (String(result.mode).toLowerCase() !== mode) throw new Error('模式修改后未能读回确认。');
      }
      this.preferences.mode = mode; await writeJson(this.preferencesPath, this.preferences);
      this.refreshedAt = 0;
    });
  }
  select(name, groupName = this.config.metadata.selector) {
    return this.exclusive(async () => {
      if (this.policy?.enabled) {
        const targetGroup = this.policy.groups.find(group => groupOutboundTag(group.id, this.policy.defaultGroupId) === groupName || group.id === groupName);
        if (targetGroup) {
          await this.selectGroupMemberInternal(targetGroup.id, name);
          return;
        }
      }
      const group = this.config.metadata.groups.find(item => item.name === groupName);
      if (!group?.members.includes(name)) throw new Error('该节点不属于当前选择组。');
      const primary = groupName === this.config.metadata.selector;
      const id = this.store.data.selectedSubscriptionId;
      const item = this.store.get(id);
      let previous = primary ? item.selection : item.groupSelections?.[groupName] ?? group.default ?? group.members[0];
      const route = `/proxies/${encodeURIComponent(groupName)}`;
      try {
        if (this.phase === 'running') {
          previous = (await this.clash(route)).now ?? previous;
          await this.clash(route, 'PUT', { name });
          const result = await this.clash(route);
          if (result.now !== name) throw new Error('节点修改后未能读回确认。');
        }
        if (primary) await writeJson(this.preferencesPath, { ...this.preferences, selection: name });
        await this.store.transact(next => {
          const saved = next.items.find(entry => entry.id === id);
          saved.groupSelections = { ...saved.groupSelections, [groupName]: name };
          if (primary) saved.selection = name;
          saved.revision++;
        });
      } catch (error) {
        if (primary) await writeJson(this.preferencesPath, { ...this.preferences, selection: previous }).catch(() => {});
        if (this.phase === 'running' && previous) await this.clash(route, 'PUT', { name: previous }).catch(() => {});
        throw error;
      }
      if (primary) this.preferences.selection = name;
      this.refreshedAt = 0;
    });
  }
  async measure(name, generation) {
    try {
      const result = await this.clash(`/proxies/${encodeURIComponent(name)}/delay?url=${encodeURIComponent('https://www.gstatic.com/generate_204')}&timeout=5000`);
      if (!Number.isFinite(result.delay) || result.delay <= 0) throw new Error('检测失败');
      if (this.child === generation && this.phase === 'running') this.measurements.set(name, { delay: result.delay, error: null });
    } catch { if (this.child === generation && this.phase === 'running') this.measurements.set(name, { delay: null, error: '超时或不可达' }); }
  }
  startMeasurement(name) {
    this.assertNotSwitching();
    if (this.phase !== 'running') throw new Error('请先启动代理再检测延迟。');
    if (this.measurement.running) throw new Error('已有延迟检测正在进行。');
    const names = name ? [name] : this.config.metadata.nodes.map(node => node.name);
    if (names.some(entry => !this.config.metadata.nodes.some(node => node.name === entry))) throw new Error('未知节点。');
    this.measurement = { running: true, total: names.length, done: 0 };
    const job = this.measurement;
    const generation = this.child;
    let cursor = 0;
    const worker = async () => {
      while (cursor < names.length && this.phase === 'running' && this.child === generation) {
        const next = names[cursor++];
        await this.measure(next, generation); job.done++;
      }
    };
    this.measurementPromise = Promise.all(Array.from({ length: Math.min(4, names.length) }, worker))
      .finally(() => { job.running = false; });
  }
  beginJob(kind, action) {
    if (this.operations.some(item => item.kind === kind && item.status === 'running' && kind === 'import')) throw conflict('已有订阅正在导入。');
    const job = { id: randomUUID(), kind, status: 'running', error: '', result: null };
    this.operations = this.operations.filter(item => item.status === 'running' || this.operations.indexOf(item) >= this.operations.length - 20);
    this.operations.push(job);
    job.promise = Promise.resolve().then(() => action(job)).then(result => { job.result = result ?? job.result; job.status = 'succeeded'; }, error => {
      job.error = this.redact(error.message);
      job.status = 'failed';
      this.log('ERROR', `${JOB_LABELS[kind] ?? '订阅操作'}失败：${job.error}`);
    });
    return job.id;
  }
  effectiveSelection(id, config) {
    const selected = this.store.get(id).selection;
    const metadata = config.metadata;
    return metadata.members.includes(selected) ? selected : metadata.groups.find(group => group.name === metadata.selector)?.default ?? metadata.members[0];
  }
  importSubscription(body) {
    this.assertNotSwitching();
    return this.beginJob('import', async job => {
      const id = await this.subscriptions.import(body);
      const notes = this.subscriptions.lastImportNotes;
      job.result = { id, notes };
      if (body.activate) await this.activate(id, true);
      return { id, notes };
    });
  }
  updateSubscription(id) {
    this.assertNotSwitching();
    return this.beginJob('update', async job => {
      const previous = this.store.get(id);
      const selected = id === this.store.data.selectedSubscriptionId || (this.policy?.enabled && this.policy.enabledSubscriptionIds.includes(id));
      const wasRunning = selected && this.phase === 'running';
      const originalConfig = this.config;
      const previousSelection = this.preferences.selection;
      this.switching = true;
      try {
        const result = await this.subscriptions.update(id);
        job.result = { id, notes: result.notes, nodeCount: result.nodeCount, restarted: false };
        if (wasRunning) {
          try {
            await this.restartInternal(id);
            job.result.restarted = true;
          } catch (error) {
            const detail = this.redact(error.message);
            try {
              if (this.child && this.phase !== 'running') await this.stopInternal();
              this.config = originalConfig; this.preferences.selection = previousSelection;
              await this.subscriptions.revert(id, previous, result.revision);
              await this.startInternal(id);
              this.lastError = '';
            } catch (recovery) {
              this.lastError = `订阅更新失败且原订阅未能恢复：${detail}；${this.redact(recovery.message)}`;
              this.log('ERROR', this.lastError);
              throw new Error(this.lastError);
            }
            throw new Error(`订阅更新失败，已恢复原订阅：${detail}`);
          }
        }
        if (selected) {
          this.config = await this.activeConfig(this.store.data.selectedSubscriptionId);
          this.preferences.selection = this.effectiveSelection(this.store.data.selectedSubscriptionId, this.config);
          this.redact = createRedactor({ old: this.base.source, current: this.config.source }, this.store.data.items.map(item => item.sourceUrl).filter(Boolean));
          this.measurements.clear(); this.refreshedAt = 0;
          await writeJson(this.preferencesPath, this.preferences).catch(() => {});
        }
        this.log('INFO', `订阅已更新：${result.nodeCount} 个节点。`);
        return job.result;
      } finally {
        this.switching = false;
        this.switchView = null;
      }
    });
  }
  activate(id, fromImport = false) {
    this.assertNotSwitching();
    this.store.get(id);
    if (!fromImport && this.operations.some(item => item.kind === 'import' && item.status === 'running')) throw conflict('正在导入订阅，请稍后切换。');
    if (id === this.store.data.selectedSubscriptionId) return Promise.resolve();
    this.switching = true;
    const action = this.lock.then(() => this.activateInternal(id));
    this.lock = action.catch(() => {});
    return action.finally(() => { this.switching = false; this.switchView = null; });
  }
  async activateInternal(id) {
    const oldId = this.store.data.selectedSubscriptionId;
    const wasRunning = this.phase === 'running';
    const original = this.config;
    const previousSelection = this.preferences.selection;
    this.switchOperation = { id: randomUUID(), from: oldId, target: id, stage: 'checking', status: 'running' };
    try {
      const candidate = await this.subscriptionConfig(id);
      await this.subscriptions.check(candidate.source);
      if (!wasRunning) {
        const selection = this.effectiveSelection(id, candidate);
        await this.store.select(id, selection);
        this.config = candidate; this.preferences.selection = selection;
        this.measurements.clear(); this.runtimeInfo = { proxies: {}, mode: this.preferences.mode };
      } else {
        // State readers keep the confirmed subscription until the target commits.
        this.switchView = await this.state();
        await writeJson(this.switchJournal, { oldId, targetId: id });
        this.switchOperation.stage = 'stopping';
        await this.restartInternal(id, () => { this.switchOperation.stage = 'starting'; });
        const selected = await this.clash(`/proxies/${encodeURIComponent(this.config.metadata.selector)}`);
        const desired = this.preferences.selection;
        if (desired && selected.now !== desired) throw new Error('目标订阅节点未能读回确认。');
        this.switchOperation.stage = 'committing';
        await this.store.select(id, desired);
      }
      this.switchOperation.status = 'succeeded'; this.switchOperation.stage = 'done';
      this.log('INFO', '订阅切换已确认。');
    } catch (error) {
      const message = this.redact(error.message);
      if (wasRunning && this.runningSubscriptionId !== oldId) {
        this.switchOperation.stage = 'restoring';
        try {
          if (this.child) await this.stopInternal();
          this.config = original; this.preferences.selection = previousSelection;
          await this.startInternal(oldId);
          this.lastError = ''; this.switchOperation.error = `切换失败，已恢复原订阅：${message}`;
        } catch (recovery) {
          this.config = original; this.preferences.selection = previousSelection;
          this.lastError = `切换失败且原订阅未能恢复：${message}；${this.redact(recovery.message)}`;
          this.switchOperation.error = this.lastError;
        }
      } else {
        this.config = original; this.preferences.selection = previousSelection;
        this.switchOperation.error = `切换失败：${message}`;
      }
      this.switchOperation.status = 'failed';
      throw new Error(this.switchOperation.error);
    } finally {
      if (this.store.data.selectedSubscriptionId === id || this.runningSubscriptionId === oldId || !wasRunning) await rm(this.switchJournal, { force: true }).catch(() => {});
    }
  }
  async selectGroupMemberInternal(groupId, memberRef) {
    if (!this.policy?.enabled) throw new Error('当前未启用自定义节点组策略。');
    const group = this.policy.groups.find(item => item.id === groupId);
    if (!group) throw new Error('节点组不存在。');
    const members = this.resolvedGroups.get(group.id) ?? [];
    const member = members.find(item => item.outboundTag === memberRef || item.key === memberRef);
    if (!member) throw new Error('该节点不属于当前节点组。');
    const tag = groupOutboundTag(group.id, this.policy.defaultGroupId);
    const route = `/proxies/${encodeURIComponent(tag)}`;
    let previousTag = null;
    const previousSelected = group.selected;
    try {
      if (this.phase === 'running') {
        previousTag = (await this.clash(route)).now ?? null;
        await this.clash(route, 'PUT', { name: member.outboundTag });
        const result = await this.clash(route);
        if (result.now !== member.outboundTag) throw new Error('节点修改后未能读回确认。');
      }
      group.selected = member.key;
      await this.policyStore.save(this.policy, this.store.data.items.map(item => item.id));
      if (group.id === this.policy.defaultGroupId) {
        this.preferences.selection = member.outboundTag;
        await writeJson(this.preferencesPath, this.preferences).catch(() => {});
      }
    } catch (error) {
      group.selected = previousSelected;
      if (this.phase === 'running' && previousTag) await this.clash(route, 'PUT', { name: previousTag }).catch(() => {});
      throw error;
    }
    this.refreshedAt = 0;
  }
  selectGroupMember(groupId, memberRef) {
    return this.exclusive(() => this.selectGroupMemberInternal(groupId, memberRef));
  }
  updatePolicy(nextPolicy) {
    return this.exclusive(async () => {
      const availableIds = this.store.data.items.map(item => item.id);
      const normalized = normalizePolicy(nextPolicy, availableIds);
      const previousPolicy = structuredClone(this.policy);
      const previousConfig = this.config;
      const previousPool = this.activePool;
      const previousResolved = this.resolvedGroups;
      const wasRunning = this.phase === 'running';
      const candidate = await this.activeConfig(this.store.data.selectedSubscriptionId, normalized);
      await this.subscriptions.check(candidate.source);
      try {
        await this.policyStore.save(normalized, availableIds);
        this.policy = normalized;
        if (wasRunning) {
          await this.restartInternal(this.store.data.selectedSubscriptionId);
        } else {
          this.config = candidate;
          this.preferences.selection = this.effectiveSelection(this.store.data.selectedSubscriptionId, this.config);
          this.redact = createRedactor({ old: this.base.source, current: this.config.source }, this.store.data.items.map(item => item.sourceUrl).filter(Boolean));
          this.measurements.clear();
          this.refreshedAt = 0;
        }
        this.log('INFO', `路由与节点组策略已保存${wasRunning ? '并应用生效。' : '。'}`);
      } catch (error) {
        const detail = this.redact(error.message);
        this.policy = previousPolicy;
        this.config = previousConfig;
        this.activePool = previousPool;
        this.resolvedGroups = previousResolved;
        if (previousPolicy) await this.policyStore.save(previousPolicy, availableIds).catch(() => {});
        if (wasRunning) {
          try {
            if (this.child && this.phase !== 'running') await this.stopInternal();
            await this.startInternal(this.store.data.selectedSubscriptionId);
            this.lastError = '';
          } catch (recovery) {
            this.lastError = `策略应用失败且原配置未能恢复：${detail}；${this.redact(recovery.message)}`;
            throw new Error(this.lastError);
          }
          throw new Error(`策略应用失败，已恢复原配置：${detail}`);
        }
        throw new Error(`策略保存失败：${detail}`);
      }
    });
  }
  setSubscriptionEnabled(id, enabled) {
    return this.exclusive(async () => {
      this.store.get(id);
      const availableIds = this.store.data.items.map(item => item.id);
      const current = structuredClone(this.policy);
      current.enabled = true;
      const set = new Set(current.enabledSubscriptionIds ?? []);
      if (enabled) set.add(id);
      else {
        if (set.size <= 1 && set.has(id)) throw conflict('至少需要保留一个启用订阅参与节点池。');
        set.delete(id);
      }
      current.enabledSubscriptionIds = availableIds.filter(entry => set.has(entry));
      const normalized = normalizePolicy(current, availableIds);
      const previousPolicy = structuredClone(this.policy);
      const previousConfig = this.config;
      const previousPool = this.activePool;
      const previousResolved = this.resolvedGroups;
      const wasRunning = this.phase === 'running';
      const candidate = await this.activeConfig(this.store.data.selectedSubscriptionId, normalized);
      await this.subscriptions.check(candidate.source);
      try {
        await this.policyStore.save(normalized, availableIds);
        this.policy = normalized;
        if (wasRunning) {
          await this.restartInternal(this.store.data.selectedSubscriptionId);
        } else {
          this.config = candidate;
          this.measurements.clear();
          this.refreshedAt = 0;
        }
        this.log('INFO', `订阅已${enabled ? '加入' : '移出'}节点池（当前启用 ${normalized.enabledSubscriptionIds.length} 个订阅）。`);
      } catch (error) {
        this.policy = previousPolicy;
        this.config = previousConfig;
        this.activePool = previousPool;
        this.resolvedGroups = previousResolved;
        if (previousPolicy) await this.policyStore.save(previousPolicy, availableIds).catch(() => {});
        if (wasRunning) {
          if (this.child && this.phase !== 'running') await this.stopInternal().catch(() => {});
          await this.startInternal(this.store.data.selectedSubscriptionId).catch(() => {});
        }
        throw error;
      }
    });
  }
  testRoute(input, draftPolicy) {
    const availableIds = this.store.data.items.map(item => item.id);
    const active = draftPolicy ? normalizePolicy(draftPolicy, availableIds) : this.policy;
    return testRouteMatch(input, active, this.bypassDomains);
  }
  async checkGroups(groupId = null) {
    this.assertNotSwitching();
    if (this.phase !== 'running') throw new Error('请先启动代理再执行节点组巡检。');
    if (!this.policy?.enabled) throw new Error('当前未启用自定义节点组策略。');
    const results = groupId ? [await this.scheduler.checkGroup(groupId, { trigger: 'manual' })] : await this.scheduler.checkAll({ trigger: 'manual' });
    this.refreshedAt = 0;
    return results;
  }
  startBandwidthTest({ groupId = null, nodeTag = null } = {}) {
    this.assertNotSwitching();
    if (this.phase !== 'running') throw new Error('请先启动代理再执行真实下载测速。');
    if (!this.policy?.enabled) throw new Error('当前未启用自定义节点组策略。');
    if (this.scheduler.bandwidthJob.running) throw conflict('已有真实下载测速正在进行。');
    void this.scheduler.runBandwidthTest({ groupId, nodeTag, trigger: 'manual' }).catch(error => {
      this.log('WARN', `下载测速失败：${this.redact(error.message)}`);
    });
  }
  async testNotification() {
    const result = await this.notifier.send('sing-box 管理器通知测试', '节点组自动切换时，你将在这里收到实时切换提醒。');
    if (!result.ok) throw new Error(result.error || '当前环境无法发送桌面通知。');
    return result;
  }
  async onSubscriptionRefreshed(id) {
    if (!this.policy?.enabled || !this.policy.skipExhaustedSubscriptions || this.phase !== 'running') return;
    const item = this.store.data.items.find(entry => entry.id === id);
    if (!item?.usage?.exhausted || !this.policy.enabledSubscriptionIds.includes(id)) return;
    // Update pool exhausted flags immediately and trigger scheduler re-evaluation
    if (this.activePool) {
      for (const node of this.activePool.pooled) {
        if (node.subscriptionId === id) node.exhausted = true;
      }
      for (const members of this.resolvedGroups.values()) {
        for (const member of members) {
          if (member.subscriptionId === id) member.exhausted = true;
        }
      }
    }
    this.log('WARN', `订阅「${item.name}」流量已耗尽，正在触发节点组自动避让切换。`);
    void this.scheduler.checkAll({ trigger: 'exhausted' });
  }
}

export function resolveSelection(selected, outbounds, proxies = {}) {
  const byTag = new Map(outbounds.map(item => [item.tag, item]));
  const visited = new Set();
  let name = selected;
  let automatic = false;
  while (name && visited.size <= 256 && !visited.has(name)) {
    visited.add(name);
    const item = byTag.get(name);
    if (!item) return { leaf: null, automatic };
    if (!['selector', 'urltest'].includes(item.type)) return { leaf: name, automatic };
    automatic ||= item.type === 'urltest';
    const next = proxies[name]?.now ?? item.default ?? item.outbounds?.[0];
    if (!item.outbounds?.includes(next)) return { leaf: null, automatic };
    name = next;
  }
  return { leaf: null, automatic };
}
