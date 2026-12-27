window.createSubscriptionUI = options => {
  const { t, subscriptionName, error: errorText } = window.managerI18n;
  const $ = id => document.getElementById(id);
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const icon = name => { const node = el('i'); node.dataset.icon = name; return node; };
  const bytes = value => `${(Number(value) / 1024 ** 3).toFixed(2)} GB`;
  const nodeLabel = value => value === 'subscription-auto' ? t('自动选择') : String(value ?? t('无', 'None'));
  const displayName = item => subscriptionName(item.name, item.id);
  const countLabel = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'}`;
  const nodeCount = count => t(`${count} 个节点`, countLabel(count, 'node'));
  const usageLabel = usage => usage?.status === 'unlimited'
    ? t(`已用 ${bytes(usage.used)} · 不限量`, `${bytes(usage.used)} used · Unlimited`)
    : t('用量未提供');
  let state, blocked = false, offline = false, signature = '', importType = 'link', importing = false, renameItem, opener, renameOpener, reimportId, reimportOpener;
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
      if (!operation) throw new Error(t('操作状态已失效，请刷新后查看订阅列表。', 'Operation status expired. Refresh the subscription list.'));
      if (operation.status === 'failed') throw Object.assign(new Error(operation.error), { result: operation.result });
      if (operation.status === 'succeeded') return operation.result;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  async function activate(id) {
    if (blocked || offline) return;
    try { await job('/api/subscriptions/activate', { id }); options.notice(t('订阅已切换', 'Subscription switched')); }
    catch (error) { options.error(error.message); }
  }
  async function togglePool(id, enabled) {
    if (blocked || offline) return;
    try {
      await options.api('/api/subscriptions/toggle', { id, enabled });
      await loadState();
      options.notice(enabled ? t('已加入节点池并应用', 'Added to the node pool') : t('已移出节点池并应用', 'Removed from the node pool'));
    } catch (error) { options.error(error.message); }
  }
  async function refresh(id) {
    if (refreshing.has(id) || offline) return;
    refreshing.add(id); signature = ''; render(state);
    try { await job('/api/subscriptions/refresh', { id }); options.notice(t('用量已刷新', 'Usage refreshed')); }
    catch (error) { options.error(error.message); }
    finally { refreshing.delete(id); signature = ''; render(state); }
  }
  function askReimport(item, trigger) {
    closeMenus();
    reimportId = item.id; reimportOpener = trigger;
    const poolMode = Boolean(state.policy?.enabled);
    const inPool = poolMode ? (state.enabledSubscriptionIds ?? []).includes(item.id) : item.id === state.selectedSubscriptionId;
    const running = poolMode ? (inPool && state.phase === 'running') : item.id === state.runningSubscriptionId;
    const effect = running ? t('sing-box 会重启以应用新节点，当前连接会中断几秒。', 'sing-box will restart to apply the new nodes, interrupting connections for a few seconds.')
      : inPool ? t('该订阅当前已启用但代理未运行，更新后启动代理才会生效。', 'This subscription is enabled. The new nodes will take effect the next time you start the proxy.')
      : t('该订阅未在使用，不会重启代理。', 'This subscription is inactive. The proxy will not restart.');
    const name = displayName(item);
    $('subscription-reimport-copy').textContent = t(`将重新下载“${name}”并替换节点。${effect}`, `This will download “${name}” again and replace its nodes. ${effect}`);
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
      const name = displayName(item);
      const nodes = nodeCount(result?.nodeCount ?? item.nodeCount);
      const changes = notes.length ? t(`，已清洗 ${notes.length} 项`, ` · ${countLabel(notes.length, 'item')} sanitized`) : '';
      options.notice(t(`${name} 已更新，共 ${nodes}${changes}`, `${name} updated · ${nodes}${changes}`));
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
    renameItem = item; renameOpener = trigger;
    $('subscription-rename-name').value = displayName(item); $('subscription-rename-error').hidden = true;
    $('subscription-rename').showModal(); $('subscription-rename-name').select();
  }
  async function remove(item) {
    closeMenus();
    try {
      const result = await options.api('/api/subscriptions/remove', { id: item.id });
      await loadState();
      const name = displayName(item);
      options.notice(t(`已删除 ${name}`, `Deleted ${name}`), async () => {
        try { await options.api('/api/subscriptions/undo', { token: result.undoToken }); await loadState(); options.notice(t('已恢复订阅', 'Subscription restored')); }
        catch (error) { options.error(error.message); }
      });
    } catch (error) { options.error(error.message); }
  }
  function card(item) {
    const name = displayName(item);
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
    const title = el('h2', 'subscription-title', name);
    const actions = el('div', 'subscription-card-actions');
    if (item.canRefresh) { const control = button('refresh', t(`刷新${name}的用量`, `Refresh usage for ${name}`), () => refresh(item.id), busyRefresh || offline); control.dataset.cardAction = 'refresh'; control.classList.toggle('spinning', busyRefresh); actions.append(control); }
    const preview = button('globe', t(`查看${name}的节点`, `View nodes for ${name}`), () => options.nodes(item.id), offline); preview.dataset.cardAction = 'nodes';
    if (poolMode) {
      const wrap = el('label', 'subscription-pool-switch');
      const sw = el('label', 'switch');
      const box = el('input');
      box.type = 'checkbox';
      box.setAttribute('role', 'switch');
      box.setAttribute('aria-label', t(`${name} 参与节点池`, `Include ${name} in the node pool`));
      box.checked = selected;
      box.disabled = blocked || offline || (selected && enabledSet.size <= 1);
      box.dataset.cardAction = 'toggle';
      box.addEventListener('change', () => { void togglePool(item.id, box.checked); });
      sw.append(box, el('span'));
      wrap.append(sw);
      actions.append(preview, wrap);
    } else {
      const label = selected ? t(`当前选用${name}`, `Currently selected: ${name}`) : t(`切换使用${name}`, `Switch to ${name}`);
      const switcher = button(selected ? 'check' : pending ? 'refresh' : 'arrow', label, () => activate(item.id), selected || blocked || offline); switcher.dataset.cardAction = 'activate';
      actions.append(preview, switcher);
    }
    const more = button('more', t(`${name}的选项`, `Options for ${name}`), () => {
      const open = menu.hidden; closeMenus(); menu.hidden = !open; more.setAttribute('aria-expanded', String(open));
      if (open) menu.querySelector('button').focus();
    }, blocked || offline); more.dataset.menuTrigger = item.id; more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', 'false');
    actions.append(more); header.append(symbol, title, actions); article.append(header);
    const status = el('div', 'subscription-card-status');
    const badgeText = pending ? t('切换中', 'Switching')
      : busyUpdate ? t('更新中', 'Updating')
        : item.usage?.exhausted ? t('额度已用完', 'No data left')
          : poolMode ? (running ? t('节点池运行中', 'Pool active') : selected ? t('已加入节点池', 'In pool') : t('未启用', 'Disabled'))
            : running ? t('使用中', 'In use') : selected ? t('已选用', 'Selected') : t('未使用', 'Inactive');
    status.append(el('span', `subscription-badge${selected && !item.usage?.exhausted ? ' selected' : ''}`, badgeText), el('span', 'muted', nodeCount(item.nodeCount))); article.append(status);
    const usage = item.usage ?? { status: 'unavailable' };
    if (usage.status === 'known') {
      const metrics = el('div', 'subscription-metrics');
      const remaining = el('div'); const balance = el('strong', 'metric-remaining', (usage.remaining / 1024 ** 3).toFixed(2)); balance.append(el('small', '', ' GB')); remaining.append(el('span', 'metric-label', t('剩余流量', 'Remaining')), balance);
      const used = el('div'); used.append(el('span', 'metric-label', t('已用 / 总额', 'Used / total')), el('span', 'metric-used', `${bytes(usage.used)} / ${bytes(usage.total)}`)); metrics.append(remaining, used);
      const progress = el('progress', 'subscription-meter'); progress.max = 1; progress.value = usage.ratio; progress.setAttribute('aria-label', t(`${name}已用流量`, `Data used by ${name}`));
      const usedPercent = `${(usage.ratio * 100).toFixed(1)}%`;
      const remainingPercent = `${((1 - usage.ratio) * 100).toFixed(1)}%`;
      const legend = el('div', 'subscription-meter-legend'); legend.append(el('span', '', t(`已用 ${usedPercent}`, `${usedPercent} used`)), el('span', '', t(`剩余 ${remainingPercent}`, `${remainingPercent} left`)));
      article.append(metrics, progress, legend);
    } else {
      const unavailable = el('div', 'subscription-unavailable'); unavailable.append(icon('activity'), el('span', '', usageLabel(usage))); article.append(unavailable);
    }
    const actualNode = running ? state.currentNode ?? item.selection : item.selection;
    const prefix = selected ? t('当前节点：', 'Current node: ') : t('上次选择：', 'Last selected: ');
    article.append(el('p', 'subscription-card-node', prefix + nodeLabel(actualNode)));
    if (item.refreshError) { const error = el('div', 'subscription-card-error'); error.setAttribute('role', 'alert'); error.append(el('span', '', errorText(item.refreshError)), button('refresh', t('重试刷新', 'Retry refresh'), () => refresh(item.id), busyRefresh || offline)); article.append(error); }
    const menu = el('div', 'subscription-menu'); menu.hidden = true; menu.setAttribute('role', 'menu');
    if (item.canRefresh) {
      const reload = el('button', '', busyUpdate ? t('正在更新…', 'Updating…') : t('重新导入', 'Reimport')); reload.type = 'button'; reload.setAttribute('role', 'menuitem');
      reload.title = t('重新下载订阅并替换节点', 'Download the subscription again and replace its nodes'); reload.disabled = blocked || offline || busyUpdate;
      reload.addEventListener('click', () => askReimport(item, more));
      menu.append(reload);
    }
    const rename = el('button', '', t('重命名', 'Rename')); rename.type = 'button'; rename.setAttribute('role', 'menuitem'); rename.addEventListener('click', () => { closeMenus(); openRename(item, more); });
    const trash = el('button', 'danger', t('删除订阅', 'Delete subscription')); trash.type = 'button'; trash.setAttribute('role', 'menuitem'); trash.disabled = selected;
    trash.title = selected ? (poolMode ? t('请先停用参与节点池', 'Remove from the node pool first') : t('请先切换至其他订阅', 'Switch to another subscription first')) : trash.textContent;
    trash.addEventListener('click', () => remove(item));
    menu.append(rename, trash); article.append(menu); return article;
  }
  function render(next, flags = {}) {
    if (!next) return;
    state = next; offline = Boolean(flags.offline ?? offline); blocked = Boolean(flags.busy ?? blocked) || importing || next.operation?.status === 'running' || next.operations?.some(item => ['import', 'update'].includes(item.kind) && item.status === 'running');
    if (next.policy?.enabled) {
      const enabledIds = new Set(next.enabledSubscriptionIds ?? []);
      const enabledItems = next.subscriptions.filter(item => enabledIds.has(item.id));
      const names = enabledItems.map(displayName).join(' · ');
      const presetCount = (next.policy.presets ?? []).filter(item => item.enabled).length;
      const ruleCount = (next.policy.rules ?? []).filter(item => item.enabled).length;
      const groupCount = next.customGroups?.length ?? 0;
      const policyLabel = next.policy.defaultPolicy === 'direct' ? t('白名单代理', 'Direct by default') : t('黑名单直连', 'Proxy outside China');
      $('overview-subscription-name').textContent = enabledItems.length > 1
        ? t(`已聚合 ${enabledItems.length} 个订阅：${names}`, `${enabledItems.length} subscriptions: ${names}`)
        : (names || t('未启用订阅', 'No subscriptions enabled'));
      $('overview-subscription-node').textContent = t(
        `${policyLabel} · ${presetCount} 个预设包 · ${ruleCount} 条自定义规则 · ${groupCount} 个节点组`,
        `${policyLabel} · ${countLabel(presetCount, 'preset')} · ${countLabel(ruleCount, 'custom rule')} · ${countLabel(groupCount, 'group')}`
      );
      const known = enabledItems.filter(item => item.usage?.status === 'known');
      const totalRemaining = known.reduce((sum, item) => sum + Number(item.usage.remaining || 0), 0);
      $('overview-subscription-usage').textContent = known.length ? t(`合计剩余 ${bytes(totalRemaining)}`, `${bytes(totalRemaining)} left in total`) : usageLabel();
    } else {
      const current = next.subscriptions.find(item => item.id === next.selectedSubscriptionId);
      $('overview-subscription-name').textContent = current ? displayName(current) : t('未选用订阅', 'No subscription selected');
      $('overview-subscription-node').textContent = nodeCount(current?.nodeCount ?? 0);
      $('overview-subscription-usage').textContent = current?.usage?.status === 'known'
        ? t(`${bytes(current.usage.remaining)} 剩余`, `${bytes(current.usage.remaining)} left`)
        : usageLabel(current?.usage);
    }
    const operation = next.operation;
    $('subscription-operation').hidden = operation?.status !== 'running';
    if (operation?.status === 'running') {
      const target = next.subscriptions.find(item => item.id === operation.target);
      const name = target ? displayName(target) : t('目标订阅', 'the selected subscription');
      const stage = {
        checking: t('检查配置', 'Checking configuration'),
        stopping: t('停止原连接', 'Stopping previous connection'),
        starting: t('等待目标就绪', 'Waiting for the new connection'),
        committing: t('保存选用项', 'Saving selection'),
        restoring: t('恢复原订阅', 'Restoring previous subscription'),
      }[operation.stage] ?? t('处理中', 'Working…');
      $('subscription-operation').textContent = t(`正在切换至 ${name} · ${stage}`, `Switching to ${name} · ${stage}`);
    }
    const query = $('subscription-search').value.trim().toLowerCase();
    const filtered = next.subscriptions.filter(item => item.name.toLowerCase().includes(query) || displayName(item).toLowerCase().includes(query));
    const count = (query ? `${filtered.length} / ` : '') + t(`${next.subscriptions.length} 个订阅`, countLabel(next.subscriptions.length, 'subscription'));
    $('subscription-count').textContent = count;
    $('subscription-empty').hidden = filtered.length !== 0;
    $('open-import').disabled = offline || blocked;
    $('refresh-subscriptions').disabled = offline || refreshing.size > 0 || !next.subscriptions.some(item => item.canRefresh);
    const nextSignature = JSON.stringify([document.documentElement.lang, next.subscriptions, next.selectedSubscriptionId, next.runningSubscriptionId, next.enabledSubscriptionIds, next.policy?.enabled, next.phase, next.currentNode, next.operation, blocked, offline, query, [...refreshing], [...updating]]);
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
    $('subscription-import-progress').textContent = disabled ? t('正在获取并检查配置…', 'Loading and checking the configuration…') : '';
  }
  $('open-import').addEventListener('click', () => { opener = document.activeElement; $('subscription-import').showModal(); $(importType === 'link' ? 'subscription-import-url' : 'subscription-import-file').focus(); });
  $('close-import').addEventListener('click', () => { if (!importing) $('subscription-import').close(); });
  $('subscription-import').addEventListener('cancel', event => { if (importing) event.preventDefault(); });
  $('subscription-import').addEventListener('close', () => {
    $('subscription-import-error').hidden = true;
    $('subscription-import-form').querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
    opener?.focus();
  });
  document.querySelectorAll('[data-import-type]').forEach(button => button.addEventListener('click', () => setImportType(button.dataset.importType)));
  $('subscription-import-form').addEventListener('submit', async event => {
    event.preventDefault(); if (importing) return;
    importing = true; importControls(true); $('subscription-import-error').hidden = true;
    const input = $(importType === 'link' ? 'subscription-import-url' : 'subscription-import-file'); input.removeAttribute('aria-invalid');
    try {
      const body = { type: importType, name: $('subscription-import-name').value, activate: $('subscription-import-activate').checked };
      if (importType === 'link') body.url = $('subscription-import-url').value.trim();
      else {
        const file = $('subscription-import-file').files[0];
        if (!file) throw new Error(t('请选择配置文件。', 'Select a configuration file.'));
        if (file.size > 5 * 1024 * 1024) throw new Error(t('配置文件超过 5 MiB。', 'The configuration file exceeds 5 MiB.'));
        body.content = await file.text(); body.filename = file.name;
      }
      const result = await job('/api/subscriptions/import', body);
      $('subscription-import').close(); $('subscription-import-form').reset(); setImportType('link');
      const notes = Array.isArray(result?.notes) ? result.notes : [];
      options.notice(notes.length
        ? t(`订阅已导入，已清洗 ${notes.length} 项，详情见日志`, `Subscription imported. ${countLabel(notes.length, 'item')} sanitized. See Logs for details.`)
        : t('订阅已导入', 'Subscription imported'));
    } catch (error) {
      const message = errorText(error.message);
      if (error.result?.id) { $('subscription-import').close(); options.error(t(`订阅已导入。${message}`, `Subscription imported. ${message}`)); }
      else { $('subscription-import-error').textContent = message; $('subscription-import-error').hidden = false; input.setAttribute('aria-invalid', 'true'); }
    } finally { importing = false; importControls(false); input.focus(); signature = ''; if (state) options.update(state); }
  });
  $('subscription-rename-form').addEventListener('submit', async event => {
    event.preventDefault(); const controls = $('subscription-rename-form').querySelectorAll('input,button'); controls.forEach(control => { control.disabled = true; });
    const value = $('subscription-rename-name').value;
    // Saving without an edit must not persist a translated default name.
    const name = value === displayName(renameItem) ? renameItem.name : value;
    try { await options.api('/api/subscriptions/rename', { id: renameItem.id, name }); await loadState(); $('subscription-rename').close(); options.notice(t('名称已保存', 'Name saved')); }
    catch (error) { $('subscription-rename-error').textContent = errorText(error.message); $('subscription-rename-error').hidden = false; }
    finally { controls.forEach(control => { control.disabled = false; }); }
  });
  $('close-rename').addEventListener('click', () => $('subscription-rename').close());
  $('subscription-rename').addEventListener('close', () => renameOpener?.isConnected ? renameOpener.focus() : $('subscription-search').focus());
  $('close-reimport').addEventListener('click', () => $('subscription-reimport').close());
  $('cancel-reimport').addEventListener('click', () => $('subscription-reimport').close());
  $('confirm-reimport').addEventListener('click', () => {
    const id = reimportId;
    $('subscription-reimport').close();
    if (offline) { options.error(t('管理器连接已断开，请稍后重试。', 'Disconnected from the manager. Try again later.')); return; }
    const item = state?.subscriptions.find(entry => entry.id === id);
    if (!item) { options.error(t('订阅已改变，请刷新后重试。', 'The subscription changed. Refresh and try again.')); return; }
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
