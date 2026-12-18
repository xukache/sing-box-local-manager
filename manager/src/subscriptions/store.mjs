import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJson, writeJson, configuration } from '../core/config.mjs';

const identifier = /^(?:local-original|[a-f0-9-]{36})$/;
export const conflict = message => Object.assign(new Error(message), { status: 409 });

export class SubscriptionStore {
  constructor(root, options = {}) {
    this.root = root;
    this.directory = path.join(root, 'manager', 'subscriptions');
    this.file = path.join(this.directory, 'state.json');
    this.write = options.write ?? writeJson;
    this.queue = Promise.resolve();
  }
  async init(base, preferences) {
    const saved = await readJson(this.file, null);
    if (saved) {
      this.validate(saved); this.data = saved;
      await this.loadConfig(saved.selectedSubscriptionId);
      return this;
    }
    const id = 'local-original';
    const configRevision = await this.snapshot(id, base.source);
    const selection = base.metadata.members.includes(preferences.selection) ? preferences.selection : base.metadata.groups.find(group => group.name === base.metadata.selector)?.default ?? base.metadata.members[0];
    const data = { schemaVersion: 1, revision: 1, selectedSubscriptionId: id, items: [{ id, name: '默认配置', sourceType: 'local', configRevision, selection, format: 'sing-box', nodeCount: base.metadata.nodes.length, usage: { status: 'unavailable' }, refreshError: '', revision: 1 }], removed: [] };
    await this.write(this.file, data); this.data = data;
    return this;
  }
  validate(data) {
    if (data.schemaVersion !== 1 || !Number.isSafeInteger(data.revision) || !Array.isArray(data.items) || !Array.isArray(data.removed)) throw new Error('订阅存储版本或结构无效，请保留文件后检查。');
    const ids = new Set();
    for (const item of [...data.items, ...data.removed.map(entry => entry.item)]) {
      if (!item || !identifier.test(item.id) || !identifier.test(item.configRevision) || typeof item.name !== 'string' || !Number.isSafeInteger(item.revision) || ids.has(item.id)) throw new Error('订阅存储记录无效。');
      if (item.groupSelections !== undefined && (!item.groupSelections || typeof item.groupSelections !== 'object' || Array.isArray(item.groupSelections) || Object.values(item.groupSelections).some(value => typeof value !== 'string' || !value || value.length > 300))) throw new Error('订阅代理组选择记录无效。');
      ids.add(item.id);
    }
    if (!data.items.some(item => item.id === data.selectedSubscriptionId)) throw new Error('已选订阅不存在，不能自动切换其他订阅。');
  }
  get(id = this.data.selectedSubscriptionId) {
    const item = this.data.items.find(entry => entry.id === id);
    if (!item) throw Object.assign(new Error('订阅不存在。'), { status: 404 });
    return structuredClone(item);
  }
  async snapshot(id, config) {
    if (!identifier.test(id)) throw new Error('订阅 ID 无效。');
    const revision = randomUUID();
    await this.write(path.join(this.directory, 'configs', id, `${revision}.json`), config);
    return revision;
  }
  configPath(item) {
    if (!identifier.test(item.id) || !identifier.test(item.configRevision)) throw new Error('订阅配置引用无效。');
    return path.join(this.directory, 'configs', item.id, `${item.configRevision}.json`);
  }
  async loadConfig(id = this.data.selectedSubscriptionId) {
    const item = this.get(id);
    const sourcePath = this.configPath(item);
    const source = await readJson(sourcePath, null);
    return configuration(source, { executable: path.join(this.root, 'sing-box.exe'), sourcePath });
  }
  transact(action, expectedRevision) {
    const operation = this.queue.then(async () => {
      if (expectedRevision !== undefined && this.data.revision !== expectedRevision) throw conflict('订阅记录已改变，请刷新后重试。');
      const next = structuredClone(this.data);
      const result = await action(next);
      next.revision++;
      this.validate(next);
      await this.write(this.file, next);
      this.data = next;
      return result;
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  async select(id, selection) {
    await this.transact(next => {
      const item = next.items.find(entry => entry.id === id);
      if (!item) throw new Error('订阅不存在。');
      next.selectedSubscriptionId = id;
      if (selection !== undefined) item.selection = selection;
      item.revision++;
    });
  }
}
