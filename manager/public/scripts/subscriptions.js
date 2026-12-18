window.createSubscriptionUI = options => {
  const $ = id => document.getElementById(id);
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const icon = name => { const node = el('i'); node.dataset.icon = name; return node; };
  const bytes = value => `${(Number(value) / 1024 ** 3).toFixed(2)} GB`;
  const nodeLabel = value => value === 'subscription-auto' ? '自动选择' : String(value ?? '无');
  let state, blocked = false, offline = false, signature = '', importType = 'link', importing = false, renameId, opener, renameOpener, reimportId, reimportOpener;
  const refreshing = new Set();
  const updating = new Set();

  function button(name, label, callback, disabled = false) {
    const node = el('button', 'icon-button'); node.type = 'button'; node.title = label; node.setAttribute('aria-label', label); node.disabled = disabled;
    node.append(icon(name)); node.addEventListener('click', callback); return node;
  }
  async function loadState() { const next = await options.api('/api/state'); options.update(next); return next; }
  async function job(route, body) {
    const accepted = await options.api(route, body);
    for (;;) {
      const next = await loadState();
      const operation = next.operations.find(item => item.id === accepted.operationId);
      if (!operation) throw new Error('操作状态已失效，请刷新后查看订阅列表。');
      if (operation.status === 'failed') throw Object.assign(new Error(operation.error), { result: operation.result });
      if (operation.status === 'succeeded') return operation.result;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  async function activate(id) {
    if (blocked || offline) return;
    try { await job('/api/subscriptions/activate', { id }); options.notice('订阅已切换'); }
    catch (error) { options.error(error.message); }
  }
  async function togglePool(id, enabled) {
    if (blocked || offline) return;
    try {
      await options.api('/api/subscriptions/toggle', { id, enabled });
      await loadState();
      options.notice(enabled ? '已加入节点池并应用' : '已移出节点池并应用');
    } catch (error) { options.error(error.message); }
  }
  async function refresh(id) {
    if (refreshing.has(id) || offline) return;
    refreshing.add(id); signature = ''; render(state);
    try { await job('/api/subscriptions/refresh', { id }); options.notice('用量已刷新'); }
    catch (error) { options.error(error.message); }
    finally { refreshing.delete(id); signature = ''; render(state); }
  }
  function askReimport(item, trigger) {
    closeMenus();
    reimportId = item.id; reimportOpener = trigger;
    const poolMode = Boolean(state.policy?.enabled);
    const inPool = poolMode ? (state.enabledSubscriptionIds ?? []).includes(item.id) : item.id === state.selectedSubscriptionId;
    const running = poolMode ? (inPool && state.phase === 'running') : item.id === state.runningSubscriptionId;
    const effect = running ? 'sing-box 会重启以应用新节点，当前连接会中断几秒。'
      : inPool ? '该订阅当前已启用但代理未运行，更新后启动代理才会生效。'
      : '该订阅未在使用，不会重启代理。';
    $('subscription-reimport-copy').textContent = `将重新下载“${item.name}”并替换节点。${effect}`;
    $('subscription-reimport').showModal();
    $('cancel-reimport').focus();
  }
  async function reimport(item) {
    closeMenus();
    if (updating.has(item.id) || offline) return;
    updating.add(item.id); signature = ''; render(state);
    try {
      const result = await job('/api/subscriptions/update', { id: item.id });
      const notes = Array.isArray(result?.notes) ? result.notes : [];
      options.notice(`${item.name} 已更新，共 ${result?.nodeCount ?? item.nodeCount} 个节点${notes.length ? `，已清洗 ${notes.length} 项` : ''}`);
    } catch (error) { options.error(error.message); }
    finally {
      updating.delete(item.id); signature = ''; render(state);
      document.querySelector(`[data-subscription-id="${CSS.escape(item.id)}"] [data-menu-trigger]`)?.focus({ preventScroll: true });
    }
  }
  function closeMenus(restore = false) {
    document.querySelectorAll('.subscription-menu:not([hidden])').forEach(menu => {
      menu.hidden = true;
      const trigger = menu.closest('article').querySelector('[data-menu-trigger]');
      trigger.setAttribute('aria-expanded', 'false'); if (restore) trigger.focus();
    });
  }
  function openRename(item, trigger) {
    renameId = item.id; renameOpener = trigger;
    $('subscription-rename-name').value = item.name; $('subscription-rename-error').hidden = true;
    $('subscription-rename').showModal(); $('subscription-rename-name').select();
  }
  async function remove(item) {
    closeMenus();
    try {
      const result = await options.api('/api/subscriptions/remove', { id: item.id });
      await loadState();
      options.notice(`已删除 ${item.name}`, async () => {
        try { await options.api('/api/subscriptions/undo', { token: result.undoToken }); await loadState(); options.notice('已恢复订阅'); }
        catch (error) { options.error(error.message); }
      });
    } catch (error) { options.error(error.message); }
  }
  function card(item) {
    const poolMode = Boolean(state.policy?.enabled);
    const enabledSet = new Set(state.enabledSubscriptionIds ?? []);
    const selected = poolMode ? enabledSet.has(item.id) : item.id === state.selectedSubscriptionId;
    const running = poolMode ? (selected && state.phase === 'running') : item.id === state.runningSubscriptionId;
    const pending = state.operation?.status === 'running' && state.operation.target === item.id;
    const busyRefresh = refreshing.has(item.id) || item.refreshing;
    const busyUpdate = updating.has(item.id);
    const article = el('article', `subscription-card${selected ? ' current' : ''}${pending ? ' pending' : ''}`); article.dataset.subscriptionId = item.id;
    const header = el('header', 'subscription-card-heading');
    const symbol = el('span', 'subscription-symbol'); symbol.append(icon('layers'));
    const title = el('h2', 'subscription-title', item.name);
    const actions = el('div', 'subscription-card-actions');
    if (item.canRefresh) { const control = button('refresh', `刷新${item.name}的用量`, () => refresh(item.id), busyRefresh || offline); control.dataset.cardAction = 'refresh'; control.classList.toggle('spinning', busyRefresh); actions.append(control); }
    const preview = button('globe', `查看${item.name}的节点`, () => options.nodes(item.id), offline); preview.dataset.cardAction = 'nodes';
    if (poolMode) {
      const wrap = el('label', 'subscription-pool-switch');
      const sw = el('label', 'switch');
      const box = el('input');
      box.type = 'checkbox';
      box.setAttribute('role', 'switch');
      box.setAttribute('aria-label', `${item.name} 参与节点池`);
      box.checked = selected;
      box.disabled = blocked || offline || (selected && enabledSet.size <= 1);
      box.dataset.cardAction = 'toggle';
      box.addEventListener('change', () => { void togglePool(item.id, box.checked); });
      sw.append(box, el('span'));
      wrap.append(sw);
      actions.append(preview, wrap);
    } else {
      const switcher = button(selected ? 'check' : pending ? 'refresh' : 'arrow', selected ? `当前选用${item.name}` : `切换使用${item.name}`, () => activate(item.id), selected || blocked || offline); switcher.dataset.cardAction = 'activate';
      actions.append(preview, switcher);
    }
    const more = button('more', `${item.name}的选项`, () => {
      const open = menu.hidden; closeMenus(); menu.hidden = !open; more.setAttribute('aria-expanded', String(open));
      if (open) menu.querySelector('button').focus();
    }, blocked || offline); more.dataset.menuTrigger = item.id; more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', 'false');
    actions.append(more); header.append(symbol, title, actions); article.append(header);
    const status = el('div', 'subscription-card-status');
    const badgeText = pending ? '切换中'
      : busyUpdate ? '更新中'
        : item.usage?.exhausted ? '额度已用完'
          : poolMode ? (running ? '节点池运行中' : selected ? '已加入节点池' : '未启用')
            : running ? '使用中' : selected ? '已选用' : '未使用';
    status.append(el('span', `subscription-badge${selected && !item.usage?.exhausted ? ' selected' : ''}`, badgeText), el('span', 'muted', `${item.nodeCount} 个节点`)); article.append(status);
    const usage = item.usage ?? { status: 'unavailable' };
    if (usage.status === 'known') {
      const metrics = el('div', 'subscription-metrics');
      const remaining = el('div'); const balance = el('strong', 'metric-remaining', (usage.remaining / 1024 ** 3).toFixed(2)); balance.append(el('small', '', ' GB')); remaining.append(el('span', 'metric-label', '剩余流量'), balance);
      const used = el('div'); used.append(el('span', 'metric-label', '已用 / 总额'), el('span', 'metric-used', `${bytes(usage.used)} / ${bytes(usage.total)}`)); metrics.append(remaining, used);
      const progress = el('progress', 'subscription-meter'); progress.max = 1; progress.value = usage.ratio; progress.setAttribute('aria-label', `${item.name}已用流量`);
      const legend = el('div', 'subscription-meter-legend'); legend.append(el('span', '', `已用 ${(usage.ratio * 100).toFixed(1)}%`), el('span', '', `剩余 ${((1 - usage.ratio) * 100).toFixed(1)}%`));
      article.append(metrics, progress, legend);
    } else {
      const unavailable = el('div', 'subscription-unavailable'); unavailable.append(icon('activity'), el('span', '', usage.status === 'unlimited' ? `已用 ${bytes(usage.used)} · 不限量` : '用量未提供')); article.append(unavailable);
    }
    const actualNode = running ? state.currentNode ?? item.selection : item.selection;
    article.append(el('p', 'subscription-card-node', `${selected ? '当前节点' : '上次选择'}：${nodeLabel(actualNode)}`));
    if (item.refreshError) { const error = el('div', 'subscription-card-error'); error.setAttribute('role', 'alert'); error.append(el('span', '', item.refreshError), button('refresh', '重试刷新', () => refresh(item.id), busyRefresh || offline)); article.append(error); }
    const menu = el('div', 'subscription-menu'); menu.hidden = true; menu.setAttribute('role', 'menu');
    if (item.canRefresh) {
      const reload = el('button', '', busyUpdate ? '正在更新…' : '重新导入'); reload.type = 'button'; reload.setAttribute('role', 'menuitem');
      reload.title = '重新下载订阅并替换节点'; reload.disabled = blocked || offline || busyUpdate;
      reload.addEventListener('click', () => askReimport(item, more));
      menu.append(reload);
    }
    const rename = el('button', '', '重命名'); rename.type = 'button'; rename.setAttribute('role', 'menuitem'); rename.addEventListener('click', () => { closeMenus(); openRename(item, more); });
    const trash = el('button', 'danger', '删除订阅'); trash.type = 'button'; trash.setAttribute('role', 'menuitem'); trash.disabled = selected; trash.title = selected ? (poolMode ? '请先停用参与节点池' : '请先切换至其他订阅') : '删除订阅'; trash.addEventListener('click', () => remove(item));
    menu.append(rename, trash); article.append(menu); return article;
  }
  function render(next, flags = {}) {
    if (!next) return;
    state = next; offline = Boolean(flags.offline ?? offline); blocked = Boolean(flags.busy ?? blocked) || importing || next.operation?.status === 'running' || next.operations?.some(item => ['import', 'update'].includes(item.kind) && item.status === 'running');
    if (next.policy?.enabled) {
      const enabledIds = new Set(next.enabledSubscriptionIds ?? []);
      const enabledItems = next.subscriptions.filter(item => enabledIds.has(item.id));
      const names = enabledItems.map(item => item.name).join(' · ');
      const presetCount = (next.policy.presets ?? []).filter(item => item.enabled).length;
      const ruleCount = (next.policy.rules ?? []).filter(item => item.enabled).length;
      const policyLabel = next.policy.defaultPolicy === 'direct' ? '白名单代理' : '黑名单直连';
      $('overview-subscription-name').textContent = enabledItems.length > 1 ? `已聚合 ${enabledItems.length} 个订阅：${names}` : (names || '未启用订阅');
      $('overview-subscription-node').textContent = `${policyLabel} · ${presetCount} 个预设包 · ${ruleCount} 条自定义规则 · ${next.customGroups?.length ?? 0} 个节点组`;
      const known = enabledItems.filter(item => item.usage?.status === 'known');
      const totalRemaining = known.reduce((sum, item) => sum + Number(item.usage.remaining || 0), 0);
      $('overview-subscription-usage').textContent = known.length ? `合计剩余 ${bytes(totalRemaining)}` : '用量未提供';
    } else {
      const current = next.subscriptions.find(item => item.id === next.selectedSubscriptionId);
      $('overview-subscription-name').textContent = current?.name ?? '未选用订阅';
      $('overview-subscription-node').textContent = `${current?.nodeCount ?? 0} 个节点`;
      $('overview-subscription-usage').textContent = current?.usage?.status === 'known' ? `${bytes(current.usage.remaining)} 剩余` : current?.usage?.status === 'unlimited' ? `已用 ${bytes(current.usage.used)} · 不限量` : '用量未提供';
    }
    const operation = next.operation;
    $('subscription-operation').hidden = operation?.status !== 'running';
    if (operation?.status === 'running') $('subscription-operation').textContent = `正在切换至 ${next.subscriptions.find(item => item.id === operation.target)?.name ?? '目标订阅'} · ${{ checking: '检查配置', stopping: '停止原连接', starting: '等待目标就绪', committing: '保存选用项', restoring: '恢复原订阅' }[operation.stage] ?? '处理中'}`;
    const query = $('subscription-search').value.trim().toLowerCase();
    const filtered = next.subscriptions.filter(item => item.name.toLowerCase().includes(query));
    $('subscription-count').textContent = `${filtered.length}${query ? ` / ${next.subscriptions.length}` : ''} 个订阅`;
    $('subscription-empty').hidden = filtered.length !== 0;
    $('open-import').disabled = offline || blocked;
    $('refresh-subscriptions').disabled = offline || refreshing.size > 0 || !next.subscriptions.some(item => item.canRefresh);
    const nextSignature = JSON.stringify([next.subscriptions, next.selectedSubscriptionId, next.runningSubscriptionId, next.enabledSubscriptionIds, next.policy?.enabled, next.phase, next.currentNode, next.operation, blocked, offline, query, [...refreshing], [...updating]]);
    if (nextSignature !== signature) {
      const focused = document.activeElement;
      const activeId = focused?.closest('[data-subscription-id]')?.dataset.subscriptionId;
      const action = focused?.dataset.cardAction;
      $('subscription-list').replaceChildren(...filtered.map(card)); signature = nextSignature;
      if (activeId && action) [...$('subscription-list').querySelectorAll('[data-subscription-id]')].find(node => node.dataset.subscriptionId === activeId)?.querySelector(`[data-card-action="${action}"]`)?.focus({ preventScroll: true });
      window.renderIcons();
    }
  }
  function setImportType(type) {
    importType = type;
    document.querySelectorAll('[data-import-type]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.importType === type)));
    $('import-url-field').hidden = type !== 'link'; $('import-file-field').hidden = type !== 'file';
    $('subscription-import-error').hidden = true;
  }
  function importControls(disabled) {
    $('subscription-import-form').querySelectorAll('input,button').forEach(control => { control.disabled = disabled; });
    $('subscription-import-progress').textContent = disabled ? '正在获取并检查配置…' : '';
  }
  $('open-import').addEventListener('click', () => { opener = document.activeElement; $('subscription-import').showModal(); $(importType === 'link' ? 'subscription-import-url' : 'subscription-import-file').focus(); });
  $('close-import').addEventListener('click', () => { if (!importing) $('subscription-import').close(); });
  $('subscription-import').addEventListener('cancel', event => { if (importing) event.preventDefault(); });
  $('subscription-import').addEventListener('close', () => opener?.focus());
  document.querySelectorAll('[data-import-type]').forEach(button => button.addEventListener('click', () => setImportType(button.dataset.importType)));
  $('subscription-import-form').addEventListener('submit', async event => {
    event.preventDefault(); if (importing) return;
    importing = true; importControls(true); $('subscription-import-error').hidden = true;
    const input = $(importType === 'link' ? 'subscription-import-url' : 'subscription-import-file'); input.removeAttribute('aria-invalid');
    try {
      const body = { type: importType, name: $('subscription-import-name').value, activate: $('subscription-import-activate').checked };
      if (importType === 'link') body.url = $('subscription-import-url').value.trim();
      else { const file = $('subscription-import-file').files[0]; if (!file) throw new Error('请选择配置文件。'); if (file.size > 5 * 1024 * 1024) throw new Error('配置文件超过 5 MiB。'); body.content = await file.text(); body.filename = file.name; }
      const result = await job('/api/subscriptions/import', body);
      $('subscription-import').close(); $('subscription-import-form').reset(); setImportType('link');
      const notes = Array.isArray(result?.notes) ? result.notes : [];
      options.notice(notes.length ? `订阅已导入，已清洗 ${notes.length} 项，详情见日志` : '订阅已导入');
    } catch (error) {
      if (error.result?.id) { $('subscription-import').close(); options.error(`订阅已导入。${error.message}`); }
      else { $('subscription-import-error').textContent = error.message; $('subscription-import-error').hidden = false; input.setAttribute('aria-invalid', 'true'); }
    } finally { importing = false; importControls(false); input.focus(); signature = ''; if (state) options.update(state); }
  });
  $('subscription-rename-form').addEventListener('submit', async event => {
    event.preventDefault(); const controls = $('subscription-rename-form').querySelectorAll('input,button'); controls.forEach(control => { control.disabled = true; });
    try { await options.api('/api/subscriptions/rename', { id: renameId, name: $('subscription-rename-name').value }); await loadState(); $('subscription-rename').close(); options.notice('名称已保存'); }
    catch (error) { $('subscription-rename-error').textContent = error.message; $('subscription-rename-error').hidden = false; }
    finally { controls.forEach(control => { control.disabled = false; }); }
  });
  $('close-rename').addEventListener('click', () => $('subscription-rename').close());
  $('subscription-rename').addEventListener('close', () => renameOpener?.isConnected ? renameOpener.focus() : $('subscription-search').focus());
  $('close-reimport').addEventListener('click', () => $('subscription-reimport').close());
  $('cancel-reimport').addEventListener('click', () => $('subscription-reimport').close());
  $('confirm-reimport').addEventListener('click', () => {
    const id = reimportId;
    $('subscription-reimport').close();
    if (offline) { options.error('管理器连接已断开，请稍后重试。'); return; }
    const item = state?.subscriptions.find(entry => entry.id === id);
    if (!item) { options.error('订阅已改变，请刷新后重试。'); return; }
    void reimport(item);
  });
  $('subscription-reimport').addEventListener('close', () => { reimportOpener?.isConnected ? reimportOpener.focus() : $('subscription-search').focus(); reimportOpener = null; });
  $('subscription-search').addEventListener('input', () => render(state));
  $('refresh-subscriptions').addEventListener('click', () => { for (const item of state.subscriptions.filter(item => item.canRefresh)) void refresh(item.id); });
  $('overview-subscription').addEventListener('click', () => options.showView('subscriptions'));
  $('back-subscriptions').addEventListener('click', () => options.showView('subscriptions'));
  document.addEventListener('click', event => { if (!event.target.closest('.subscription-menu') && !event.target.closest('[data-menu-trigger]')) closeMenus(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeMenus(true);
    const menu = event.target.closest('.subscription-menu');
    if (menu && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault(); const buttons = [...menu.querySelectorAll('button:not(:disabled)')]; const index = buttons.indexOf(document.activeElement);
      buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }
  });
  return { render, activate };
};
