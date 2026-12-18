import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configuration, runtimeConfig, createRedactor } from '../core/config.mjs';
import { parseSubscription } from './format.mjs';
import { composeSubscription } from './config.mjs';
import { downloadSubscription, subscriptionURL } from './fetch.mjs';
import { parseUsage } from './usage.mjs';
import { executeFile } from '../core/processes.mjs';
import { conflict } from './store.mjs';
import { prepareClashImport } from './clash-clean.mjs';

function validName(value, fallback) {
  const name = typeof value === 'string' ? value.trim() || fallback : fallback;
  if (!name || name.length > 100 || /[\u0000-\u001f]/.test(name)) throw new Error('订阅名称须为 1–100 个字符。');
  return name;
}

export class Subscriptions {
  constructor(store, base, options = {}) {
    this.store = store; this.base = base; this.root = store.root;
    this.execute = options.execute ?? executeFile;
    this.download = options.download ?? downloadSubscription;
    this.guard = options.guard ?? (() => {});
    this.logger = options.log ?? (() => {});
    this.lastImportNotes = [];
    this.refreshes = new Map();
  }
  async check(source) {
    const directory = await mkdtemp(path.join(tmpdir(), 'singbox candidate '));
    try {
      const file = path.join(directory, 'config.json');
      await writeFile(file, JSON.stringify(runtimeConfig(source, this.root, 'candidate-check')), { mode: 0o600 });
      try { await this.execute(path.join(this.root, 'sing-box.exe'), ['check', '-c', file], { cwd: this.root, timeout: 20000 }); }
      catch (error) { throw new Error(`配置检查失败：${createRedactor(source)(error.stderr || error.stdout || error.message).slice(0, 1000)}`); }
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
  async prepare(content, sanitize) {
    const notes = [];
    let value = content;
    if (sanitize) {
      const prepared = prepareClashImport(value);
      if (prepared) {
        value = prepared.content;
        notes.push(...prepared.notes);
        for (const note of notes) this.logger('WARN', `订阅清洗：${note}`);
      }
    }
    const parsed = await parseSubscription(value, { root: this.root, execute: this.execute });
    const source = composeSubscription(this.base.source, parsed);
    await this.check(source);
    return { parsed, source, notes };
  }
  async import(body) {
    this.guard();
    if (this.importing) throw conflict('已有订阅正在导入。');
    this.importing = true;
    try {
      if (!body || !['link', 'file'].includes(body.type)) throw new Error('请选择订阅链接或本地文件。');
      const sourceUrl = body.type === 'link' ? subscriptionURL(body.url) : undefined;
      const fingerprint = createHash('sha256').update(sourceUrl ?? String(body.content ?? '')).digest('hex');
      const duplicate = () => this.store.data.items.some(item => item.fingerprint === fingerprint);
      if (duplicate()) throw conflict('该订阅已导入，可在订阅卡片的菜单中选择“重新导入”获取最新节点。');
      const response = sourceUrl ? await this.download(sourceUrl) : { content: body.content, userinfo: null };
      this.lastImportNotes = [];
      const { parsed, source, notes } = await this.prepare(response.content, Boolean(sourceUrl));
      this.lastImportNotes = notes;
      this.guard();
      const id = randomUUID();
      const configRevision = await this.store.snapshot(id, source);
      const metadata = configuration(source).metadata;
      const usage = parseUsage(response.userinfo);
      const item = { id, name: validName(body.name, sourceUrl ? new URL(sourceUrl).hostname : path.basename(String(body.filename || '本地配置'))), sourceType: sourceUrl ? 'link' : 'local', sourceUrl, fingerprint, configRevision, format: parsed.format, selection: metadata.groups.find(group => group.name === metadata.selector)?.default, nodeCount: metadata.nodes.length, usage: usage.status === 'invalid' ? { status: 'unavailable' } : usage, refreshError: '', revision: 1 };
      await this.store.transact(next => { this.guard(); if (duplicate()) throw conflict('该订阅已导入，可在订阅卡片的菜单中选择“重新导入”获取最新节点。'); next.items.push(item); });
      return id;
    } finally { this.importing = false; }
  }
  async update(id) {
    if (this.importing) throw conflict('已有订阅正在导入或更新。');
    this.importing = true;
    try {
      const original = this.store.get(id);
      if (!original.sourceUrl) throw new Error('本地配置没有可更新的订阅地址，请通过“导入订阅”添加新配置。');
      const response = await this.download(original.sourceUrl);
      const { parsed, source, notes } = await this.prepare(response.content, true);
      const metadata = configuration(source).metadata;
      const selection = metadata.members.includes(original.selection) ? original.selection : metadata.groups.find(group => group.name === metadata.selector)?.default ?? metadata.members[0];
      const groupSelections = {};
      for (const [group, member] of Object.entries(original.groupSelections ?? {})) {
        if (metadata.groups.find(entry => entry.name === group)?.members.includes(member)) groupSelections[group] = member;
      }
      const usage = parseUsage(response.userinfo);
      const configRevision = await this.store.snapshot(id, source);
      let revision = original.revision;
      await this.store.transact(next => {
        const item = next.items.find(entry => entry.id === id);
        if (!item || item.revision !== original.revision) throw conflict('订阅已改变，请重试更新。');
        item.configRevision = configRevision;
        item.format = parsed.format;
        item.selection = selection;
        item.groupSelections = groupSelections;
        item.nodeCount = metadata.nodes.length;
        if (usage.status !== 'invalid') item.usage = usage;
        item.refreshError = '';
        item.revision++;
        revision = item.revision;
      });
      return { id, notes, nodeCount: metadata.nodes.length, revision, previous: structuredClone(original) };
    } finally { this.importing = false; }
  }
  async revert(id, previous, expectedRevision) {
    await this.store.transact(next => {
      const item = next.items.find(entry => entry.id === id);
      if (!item) throw new Error('订阅不存在。');
      if (item.revision !== expectedRevision) throw conflict('订阅已被其他操作修改，未自动恢复。');
      Object.assign(item, structuredClone(previous), { revision: item.revision + 1 });
    });
  }
  refresh(id) {
    if (this.refreshes.has(id)) return this.refreshes.get(id);
    const promise = this.refreshInternal(id).finally(() => this.refreshes.delete(id));
    this.refreshes.set(id, promise); return promise;
  }
  async refreshInternal(id) {
    const original = this.store.get(id);
    if (!original.sourceUrl) throw new Error('本地配置没有可刷新的用量接口。');
    try {
      const response = await this.download(original.sourceUrl, { headersOnly: true });
      const usage = parseUsage(response.userinfo);
      if (usage.status === 'invalid') throw new Error('订阅服务返回的用量数据无效。');
      await this.store.transact(next => {
        const item = next.items.find(entry => entry.id === id);
        if (!item || item.revision !== original.revision) throw conflict('订阅已改变，忽略本次刷新结果。');
        item.usage = usage; item.refreshError = ''; item.revision++;
      });
    } catch (error) {
      const message = createRedactor({}, [original.sourceUrl])(error.message);
      await this.store.transact(next => {
        const item = next.items.find(entry => entry.id === id);
        if (item?.revision === original.revision) { item.refreshError = message; item.revision++; }
      }).catch(() => {});
      throw new Error(message);
    }
  }
  list() {
    return this.store.data.items.map(item => ({ id: item.id, name: item.name, nodeCount: item.nodeCount, selection: item.selection ?? null, usage: item.usage, refreshError: item.refreshError, refreshing: this.refreshes.has(item.id), canRefresh: Boolean(item.sourceUrl), selected: item.id === this.store.data.selectedSubscriptionId }));
  }
  async nodes(id) {
    const item = this.store.get(id);
    const { metadata } = await this.store.loadConfig(id);
    return { id, name: item.name, selection: item.selection, nodes: metadata.nodes, automatic: metadata.automatic, members: metadata.members, groups: metadata.groups, groupSelections: item.groupSelections ?? {} };
  }
  async rename(id, name) {
    this.guard(); const normalized = validName(name, '');
    await this.store.transact(next => { const item = next.items.find(entry => entry.id === id); if (!item) throw new Error('订阅不存在。'); item.name = normalized; item.revision++; });
  }
  async remove(id) {
    this.guard(); const token = randomUUID();
    await this.store.transact(next => {
      if (id === next.selectedSubscriptionId) throw conflict('当前选用订阅不可删除，请先切换。');
      const index = next.items.findIndex(entry => entry.id === id);
      if (index < 0) throw new Error('订阅不存在。');
      const [item] = next.items.splice(index, 1);
      next.removed = next.removed.filter(entry => entry.expires > Date.now());
      next.removed.push({ token, item, expires: Date.now() + 9000 });
    });
    return token;
  }
  async undo(token) {
    this.guard();
    await this.store.transact(next => {
      const index = next.removed.findIndex(entry => entry.token === token && entry.expires > Date.now());
      if (index < 0) throw new Error('撤销已过期。');
      const [{ item }] = next.removed.splice(index, 1);
      if (next.items.some(entry => entry.fingerprint && entry.fingerprint === item.fingerprint)) throw conflict('该订阅已重新导入。');
      item.revision++; next.items.push(item);
    });
  }
}
