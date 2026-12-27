(() => {
  const $ = id => document.getElementById(id);
  const token = document.querySelector('meta[name="manager-token"]').content;
  const { t, subscriptionName, error: localizeError } = window.managerI18n;
  const nodeCount = n => t(`${n} 个节点`, `${n} ${n === 1 ? 'node' : 'nodes'}`);
  const protocols = { trojan: 'Trojan', shadowsocks: 'Shadowsocks', vless: 'VLESS', hysteria2: 'Hysteria2', anytls: 'AnyTLS', vmess: 'VMess' };
  let state = null;
  let pendingAction = '';
  let disconnected = false;
  let exited = false;
  let view = 'overview';
  let actionError = '';
  let dismissedError = '';
  let entries = [];
  let after = 0;
  let paused = false;
  let logSignature = '';
  let nodeSignature = '';
  let groupSignature = '';
  let fetching = false;
  let noticeTimer;
  let bypassDirty = false;
  let inspected = null;
  let previewRequest = 0;
  let subscriptionUI;
  let routingUI;
  let groupsUI;
  const operationBusy = () => state?.operation?.status === 'running' || state?.operations?.some(item => item.kind === 'import' && item.status === 'running');
  function updateState(next) {
    if (state?.sequence && next.sequence < state.sequence) return;
    state = next; render();
  }
  async function showNodes(id = null) {
    const request = ++previewRequest;
    try {
      const shouldPreview = Boolean(id) && (state?.policy?.enabled ? true : id !== state?.selectedSubscriptionId);
      const next = shouldPreview ? await api(`/api/subscriptions/nodes?id=${encodeURIComponent(id)}`) : null;
      if (request !== previewRequest) return;
      inspected = next; nodeSignature = ''; showView('nodes'); render();
    } catch (error) { actionError = error.message; render(); }
  }

  function element(tag, className, text) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined) result.textContent = text;
    return result;
  }
  function icon(name) { const result = element('i'); result.dataset.icon = name; return result; }

  // On touch screens :active may arrive only after the finger lifts.
  let pressedButton;
  function releaseButton() {
    pressedButton?.classList.remove('is-pressed');
    pressedButton = null;
  }
  document.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.pointerType === 'mouse') return;
    releaseButton();
    pressedButton = event.target.closest('button:enabled');
    pressedButton?.classList.add('is-pressed');
  });
  for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, releaseButton);

  function nameOf(name) { return String(name ?? '').replace(/^[\p{Regional_Indicator}\s]+/u, '').trim(); }
  function regionOf(name) {
    const match = String(name ?? '').match(/[\p{Regional_Indicator}]{2}/u);
    if (match) return [...match[0]].map(char => String.fromCharCode(char.codePointAt(0) - 0x1f1e6 + 65)).join('');
    const countries = [['香港','HK'],['日本','JP'],['台湾','TW'],['新加坡','SG'],['美国','US'],['韩国','KR'],['德国','DE'],['英国','UK'],['法国','FR']];
    return countries.find(([label]) => String(name).includes(label))?.[1] ?? '·';
  }
  function duration(startedAt) {
    const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(part => String(part).padStart(2, '0')).join(':');
  }
  function notice(message, undo) {
    $('notice').replaceChildren(document.createTextNode(message)); $('notice').hidden = false;
    if (undo) { const button = element('button', 'notice-undo', t('撤销', 'Undo')); button.type = 'button'; button.addEventListener('click', undo, { once: true }); $('notice').append(button); }
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { $('notice').hidden = true; }, undo ? 9000 : message.length > 24 ? 4500 : 2400);
  }
  async function api(route, body) {
    const response = await fetch(route, { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Manager-Token': token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || t(`请求失败（${response.status}）`, `Request failed (${response.status})`));
    return result;
  }
  function showView(next) {
    view = next;
    for (const button of document.querySelectorAll('[data-view]')) {
      const key = button.dataset.view;
      const section = $(`${key}-view`);
      section.hidden = key !== next;
      section.classList.toggle('active', key === next);
      button.classList.toggle('active', key === next);
      button.setAttribute('aria-current', key === next ? 'page' : 'false');
      if (key === next) $('page-title').textContent = button.title;
    }
    if (next === 'logs') renderLogs(true);
  }
  async function action(route, body = {}, message) {
    if (pendingAction || exited || operationBusy()) return;
    pendingAction = route; actionError = ''; dismissedError = ''; render();
    try {
      await api(route, body);
      if (route === '/api/exit') {
        exited = true; disconnected = true;
        $('service-title').textContent = t('管理器已退出', 'Manager closed');
        $('service-detail').textContent = t('代理已停止', 'Proxy stopped');
        $('connection-hint').querySelector('span:last-child').textContent = t('已退出', 'Closed');
        notice(t('管理器已退出', 'Manager closed')); return;
      }
      updateState(await api('/api/state'));
      if (message) notice(message);
      return true;
    } catch (error) { actionError = error.message; return false; }
    finally { pendingAction = ''; render(); }
  }
  function errorMessage() {
    if (disconnected) return exited ? '' : t('管理服务连接中断。', 'Lost connection to the manager.');
    return actionError || state?.lastError || (state?.phase === 'running' && !state.apiAvailable ? state.apiError || t('Clash API 暂时不可达。', 'Clash API is temporarily unavailable.') : '') || state?.proxyWarning || (state?.proxy.available === false ? t(`Windows 系统代理状态暂时无法读取：${state.proxy.error || '系统访问失败'}`, `Cannot read Windows proxy settings. ${localizeError(state.proxy.error || 'Access failed')}`) : '');
  }
  function renderNodes() {
    if (!state) return;
    if (!state.policy?.enabled && inspected?.id === state.selectedSubscriptionId) inspected = null;
    const preview = Boolean(inspected);
    const policyEnabled = Boolean(state.policy?.enabled) && !preview;
    const rawNodes = preview
      ? inspected.nodes.map(node => ({ ...node, rawTag: node.name, selectable: false, tested: false, delay: null, bandwidth: null, selected: node.name === inspected.selection, current: false }))
      : state.nodes.filter(node => !(policyEnabled && state.policy.excludeInfoNodes && node.isInfo));
    const sourceNodes = rawNodes;
    const locked = Boolean(pendingAction) || operationBusy();
    if (policyEnabled) {
      const count = (state.enabledSubscriptionIds ?? []).length;
      $('nodes-subscription-name').textContent = t(`跨订阅节点池（已启用 ${count} 个订阅）`, `Node pool · ${count} ${count === 1 ? 'subscription' : 'subscriptions'} enabled`);
      $('nodes-subscription-state').textContent = state.policy.defaultPolicy === 'direct' ? t('白名单代理', 'Direct by default') : t('黑名单直连', 'Proxy outside China');
    } else {
      const selectedSubscription = state.subscriptions?.find(item => item.id === state.selectedSubscriptionId);
      $('nodes-subscription-name').textContent = preview ? subscriptionName(inspected.name, inspected.id) : subscriptionName(selectedSubscription?.name, selectedSubscription?.id) ?? t('当前订阅', 'Current subscription');
      $('nodes-subscription-state').textContent = preview ? t('订阅节点预览', 'Preview') : state.runningSubscriptionId === state.selectedSubscriptionId ? t('使用中', 'In use') : t('已选用', 'Selected');
    }
    $('activate-inspected').hidden = !preview || Boolean(state.policy?.enabled);
    $('activate-inspected').disabled = locked || disconnected;
    document.querySelector('#nodes-view .automatic-row').hidden = preview || policyEnabled;
    const groups = preview ? inspected.groups ?? [] : state.metadata.groups;
    const selections = preview ? inspected.groupSelections ?? {} : state.groupSelections ?? {};
    const groupKey = JSON.stringify([groups, selections, preview, policyEnabled, locked, disconnected, state.phase]);
    $('node-groups').hidden = policyEnabled || groups.length < 2;
    if (!policyEnabled && groupKey !== groupSignature && !$('node-groups').contains(document.activeElement)) {
      groupSignature = groupKey;
      $('node-groups').replaceChildren(...groups.map(group => {
        const label = element('label', 'node-group');
        label.append(element('span', '', nameOf(group.name)));
        const select = element('select'); select.setAttribute('aria-label', t(`代理组 ${nameOf(group.name)}`, `Proxy group ${nameOf(group.name)}`));
        for (const name of group.members) { const option = element('option', '', nameOf(name)); option.value = name; select.append(option); }
        select.value = selections[group.name] ?? group.default ?? group.members[0];
        select.disabled = preview || locked || disconnected || ['starting', 'stopping'].includes(state.phase);
        select.addEventListener('change', async () => {
          select.blur(); groupSignature = '';
          await action('/api/select', { group: group.name, name: select.value }, t(`已选择 ${nameOf(select.value)}`, `Selected ${nameOf(select.value)}`));
        });
        label.append(select); return label;
      }));
    }
    groupsUI?.render(state, { busy: locked, offline: disconnected, preview });
    const query = $('node-search').value.trim().toLowerCase();
    const sort = $('node-sort').value;
    const bwRunning = Boolean(state.scheduler?.bandwidthJob?.running);
    const signature = JSON.stringify([sourceNodes, inspected?.id, state.selection, state.currentNode, state.phase, state.measurement.running, bwRunning, locked, disconnected, query, sort]);
    if (signature === nodeSignature) return;
    nodeSignature = signature;
    const focusedName = document.activeElement?.dataset.pick;
    const filtered = sourceNodes.filter(node => `${node.name} ${node.rawTag ?? ''} ${node.subscriptionName ?? ''} ${subscriptionName(node.subscriptionName, node.subscriptionId) ?? ''} ${node.type}`.toLowerCase().includes(query));
    if (sort === 'delay') filtered.sort((a, b) => (a.delay ?? Infinity) - (b.delay ?? Infinity));
    if (sort === 'bandwidth') filtered.sort((a, b) => (b.bandwidth?.mbps ?? -1) - (a.bandwidth?.mbps ?? -1));
    if (sort === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name, document.documentElement.lang));
    const overviewPool = state.nodes.filter(node => !(state.policy?.enabled && state.policy.excludeInfoNodes && node.isInfo));
    const overview = [...overviewPool].sort((a, b) => Number(b.current || b.selected) - Number(a.current || a.selected)).slice(0, 6);
    const createRow = (node, previewRow = false) => {
      const displayName = nameOf(node.rawTag ?? node.name);
      const row = element('div', `node-row${node.selected ? ' selected' : ''}${node.current ? ' current' : ''}`);
      const choose = element('button', 'node-identity'); choose.type = 'button'; choose.dataset.pick = node.name;
      choose.setAttribute('aria-label', t(`选择 ${displayName}`, `Select ${displayName}`));
      choose.setAttribute('aria-pressed', String(node.selected));
      choose.disabled = locked || disconnected || previewRow || !node.selectable || ['starting','stopping'].includes(state.phase);
      choose.append(element('span', 'region-badge', regionOf(node.rawTag ?? node.name)));
      const text = element('span', 'node-text');
      const nameLine = element('span', 'node-name', displayName);
      if (node.subscriptionName) {
        nameLine.append(element('span', `node-sub-badge${node.exhausted ? ' exhausted' : ''}`, subscriptionName(node.subscriptionName, node.subscriptionId) + (node.exhausted ? t(' · 已耗尽', ' · No data left') : '')));
      }
      text.append(nameLine, element('span', 'node-protocol', protocols[node.type] ?? node.type));
      choose.append(text);
      choose.addEventListener('click', () => action('/api/select', { name: node.name }, t(`已选择 ${displayName}`, `Selected ${displayName}`)));
      const latency = element('span', `node-delay${!node.tested ? ' pending' : node.error ? ' failed' : node.delay > 150 ? ' slow' : ''}`);
      if (node.delay) { latency.append(document.createTextNode(String(node.delay)), element('small', '', ' ms')); }
      else latency.textContent = node.tested ? t('不可达', 'Offline') : t('未检测', 'Untested');
      if (node.error) latency.title = localizeError(node.error);
      const bw = element('span', `node-bw${!node.bandwidth ? ' pending' : node.bandwidth.error ? ' failed' : ''}`);
      if (node.bandwidth?.mbps) bw.textContent = `${node.bandwidth.mbps} MB/s`;
      else if (node.bandwidth?.error) { bw.textContent = t('测速失败', 'Failed'); bw.title = localizeError(node.bandwidth.error); }
      else bw.textContent = '';
      const test = element('button', 'icon-button test-node'); test.title = t('检测延迟'); test.setAttribute('aria-label', t(`检测 ${displayName} 的延迟`, `Test latency for ${displayName}`)); test.append(icon('activity'));
      test.disabled = locked || disconnected || previewRow || state.phase !== 'running' || state.measurement.running;
      test.addEventListener('click', () => action('/api/test', { name: node.name }));
      const speedBtn = element('button', 'icon-button test-node'); speedBtn.title = t('真实下载测速', 'Test download speed'); speedBtn.setAttribute('aria-label', t(`对 ${displayName} 进行下载测速`, `Test download speed for ${displayName}`)); speedBtn.append(icon('gauge'));
      speedBtn.hidden = !policyEnabled || previewRow;
      speedBtn.disabled = locked || disconnected || state.phase !== 'running' || bwRunning;
      speedBtn.addEventListener('click', () => action('/api/groups/speedtest', { nodeTag: node.name }, t(`开始测速：${displayName}`, `Testing speed for ${displayName}`)));
      const selection = element('span', 'node-selection');
      if (node.current || node.selected) selection.append(icon('check'));
      else selection.append(element('span', 'radio'));
      row.append(choose, latency, ...(policyEnabled && !previewRow ? [bw] : []), test, ...(policyEnabled && !previewRow ? [speedBtn] : []), selection); return row;
    };
    $('overview-node-list').replaceChildren(...overview.map(node => createRow(node)));
    $('full-node-list').replaceChildren(...filtered.map(node => createRow(node, preview)));
    $('no-nodes').hidden = filtered.length !== 0;
    $('nodes-count').textContent = `${t('节点')} · ${filtered.length}${query ? ` / ${sourceNodes.length}` : ''}`;
    document.querySelector('#nodes-view .list-heading')?.classList.toggle('pooled', policyEnabled);
    if (focusedName) [...document.querySelectorAll('[data-pick]')].find(button => button.dataset.pick === focusedName && button.closest('.view').hidden === false)?.focus({ preventScroll: true });
    window.renderIcons();
  }
  function render() {
    const busy = Boolean(pendingAction);
    const locked = busy || operationBusy();
    const error = errorMessage();
    $('error-text').textContent = localizeError(error);
    $('error').hidden = !error || error === dismissedError;
    const connected = Boolean(state && !disconnected && !exited);
    const ready = connected && state.phase === 'running' && state.apiAvailable;
    $('connection-hint').className = `connection-hint${ready ? ' ready' : disconnected ? ' failed' : ''}`;
    const hint = exited ? t('已退出', 'Closed')
      : disconnected ? t('管理器连接中断', 'Disconnected')
      : !state ? t('正在连接管理器')
      : ready ? t('服务连接正常', 'Service online')
      : state.phase === 'starting' ? t('服务启动中', 'Starting service')
      : state.phase === 'stopping' ? t('服务停止中', 'Stopping service')
      : state.phase === 'error' ? t('启动或运行异常', 'Service error')
      : t('管理器已连接', 'Manager connected');
    $('connection-hint').querySelector('span:last-child').textContent = hint;
    if (exited) {
      $('service-title').textContent = t('管理器已退出', 'Manager closed'); $('service-detail').textContent = t('代理已停止', 'Proxy stopped');
      $('power-mark').className = 'power-mark';
    } else if (state) {
      const phaseLabel = {
        stopped: t('代理未启动', 'Proxy stopped'),
        starting: t('正在启动代理', 'Starting proxy'),
        running: ready ? t('代理运行中', 'Proxy running') : t('控制接口异常', 'API unavailable'),
        stopping: t('正在停止代理', 'Stopping proxy'),
        error: t('代理状态异常', 'Proxy error'),
      };
      $('service-title').textContent = phaseLabel[state.phase] ?? t('状态未知', 'Unknown status');
      const modes = { rule: t('规则模式', 'Rule mode'), global: t('全局模式', 'Global mode'), direct: t('直连模式', 'Direct mode') };
      $('service-detail').textContent = state.phase === 'running' && state.startedAt ? t('已运行 ', 'Uptime ') + duration(state.startedAt)
        : state.phase === 'starting' ? t('正在检查配置与服务就绪状态', 'Checking configuration and service status')
        : state.phase === 'stopping' ? t('正在恢复系统代理设置', 'Restoring system proxy settings')
        : state.phase === 'stopped' ? `${nodeCount(state.metadata.nodes.length)} · ${modes[state.mode] ?? state.mode}`
        : t('详见运行日志', 'See logs for details');
      $('power-mark').className = `power-mark ${state.phase}`;
    }
    const ownedProcess = Boolean(state?.pid);
    $('power-button').classList.toggle('stop', ownedProcess);
    const pendingLabel = { '/api/start': t('启动中…', 'Starting…'), '/api/stop': t('停止中…', 'Stopping…'), '/api/restart': t('重启中…', 'Restarting…') }[pendingAction];
    $('power-button').querySelector('span').textContent = pendingLabel || (state?.phase === 'starting' ? t('启动中…', 'Starting…') : state?.phase === 'stopping' ? t('停止中…', 'Stopping…') : ownedProcess ? t('停止代理', 'Stop proxy') : t('启动代理'));
    $('restart-button').classList.toggle('spinning', pendingAction === '/api/restart');
    $('power-button').disabled = !connected || locked || ['starting','stopping'].includes(state?.phase);
    $('restart-button').disabled = !connected || locked || !ownedProcess || ['starting','stopping'].includes(state?.phase);
    $('proxy-toggle').disabled = !connected || locked || ['starting','stopping'].includes(state?.phase);
    $('restore-proxy').disabled = !connected || locked;
    $('exit-manager').disabled = !connected || locked;
    $('startup-toggle').disabled = !connected || locked || state?.startup?.available === false;
    $('notify-toggle').disabled = !connected || locked || !state?.policy;
    $('test-notify').disabled = !connected || locked;
    $('skip-exhausted-toggle').disabled = !connected || locked || !state?.policy;
    $('exclude-info-toggle').disabled = !connected || locked || !state?.policy;
    $('bypass-domains').disabled = !connected || locked;
    $('save-bypass').disabled = !connected || locked || !bypassDirty;
    $('discard-bypass').disabled = !connected || locked || !bypassDirty;
    if (!state) return;
    if (!busy) {
      $('startup-toggle').checked = Boolean(state.startup?.enabled && state.startup.autoStart);
      if (state.policy) {
        $('notify-toggle').checked = state.policy.notifications?.desktop !== false;
        $('skip-exhausted-toggle').checked = state.policy.skipExhaustedSubscriptions !== false;
        $('exclude-info-toggle').checked = state.policy.excludeInfoNodes !== false;
      }
    }
    $('startup-status').textContent = state.startup?.available === false ? localizeError(state.startup.error) : state.startup?.enabled && state.startup.autoStart ? t('已启用', 'Enabled') : state.startup?.enabled !== state.startup?.autoStart ? t('自启设置不一致', 'Startup settings don’t match') : t('已关闭', 'Off');
    if (!bypassDirty) $('bypass-domains').value = (state.bypassDomains ?? []).join('\n');
    const exceptions = state.bypassDomains?.length ?? 0;
    const savedLabel = state.proxy.owned ? t('已应用') : t('已保存', 'Saved');
    $('bypass-status').textContent = bypassDirty ? t('未保存', 'Unsaved')
      : state.proxyWarning && state.desiredProxy ? t('已保存 · 系统代理未生效', 'Saved · System proxy inactive')
      : `${savedLabel} · ${t(`${exceptions} 项`, `${exceptions} ${exceptions === 1 ? 'entry' : 'entries'}`)}`;
    if (!busy) $('proxy-toggle').checked = Boolean(state.desiredProxy || state.proxy.owned);
    $('proxy-status').textContent = pendingAction === '/api/proxy' ? t('设置中…', 'Updating…')
      : state.proxy.available === false ? t('状态不可读', 'Unavailable')
      : state.proxy.owned ? t('已开启', 'On')
      : state.proxyWarning ? t('未生效', 'Inactive')
      : state.proxy.enabled ? t('外部代理', 'External')
      : state.phase !== 'running' && state.desiredProxy ? t('待开启', 'Pending')
      : t('已关闭', 'Off');
    const node = state.nodes.find(entry => entry.name === state.currentNode);
    const defaultCustom = state.policy?.enabled ? state.customGroups?.find(group => group.isDefault) : null;
    $('current-node').textContent = state.currentNode ? nameOf(node?.rawTag ?? state.currentNode) : state.phase === 'running' ? (state.selection ? nameOf(state.selection) : t('等待节点信息', 'Waiting for node details')) : t('未启动');
    $('current-region').textContent = state.currentNode ? regionOf(node?.rawTag ?? state.currentNode) : '—';
    const strategyTag = defaultCustom ? ({ urltest: t('自动优选', 'Auto select'), fallback: t('故障转移', 'Failover'), selector: t('手动选择', 'Manual'), sticky: t('固定优先', 'Sticky failover') }[defaultCustom.strategy] ?? defaultCustom.name) : (state.automaticSelected ? t('自动选择') : t('手动选择', 'Manual'));
    $('current-node-detail').textContent = `${strategyTag}${node?.subscriptionName ? ` · ${subscriptionName(node.subscriptionName, node.subscriptionId)}` : ''}${node?.delay ? ` · ${node.delay} ms` : ''}${node?.bandwidth?.mbps ? ` · ${node.bandwidth.mbps} MB/s` : ''}`;
    $('http-address').textContent = `127.0.0.1:${state.metadata.httpPort}`;
    $('socks-address').textContent = state.metadata.socksPort ? `127.0.0.1:${state.metadata.socksPort}` : t('未配置', 'Not configured');
    for (const button of document.querySelectorAll('button[data-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === state.mode));
      button.disabled = !connected || locked || ['starting','stopping'].includes(state.phase);
    }
    document.querySelector('.setup-band .segments').dataset.mode = state.mode;
    for (const button of document.querySelectorAll('.test-all')) {
      button.disabled = !connected || locked || (Boolean(inspected) && button.closest('#nodes-view')) || state.phase !== 'running' || state.measurement.running;
      button.querySelector('span').textContent = state.measurement.running ? `${t('检测中', 'Testing')} ${state.measurement.done}/${state.measurement.total}` : t('检测延迟');
    }
    $('automatic-detail').textContent = state.automaticSelected && state.currentNode ? nameOf(state.currentNode) : state.metadata.automatic.length ? state.metadata.automatic.join(' / ') : t('未配置自动选择组', 'No auto-select group configured');
    $('select-auto').textContent = state.automaticSelected ? t('已选择', 'Selected') : t('选择');
    $('select-auto').disabled = !connected || locked || !state.metadata.automatic.some(name => state.metadata.members.includes(name)) || state.automaticSelected;
    $('overview-summary').textContent = state.phase === 'running' ? `${nodeCount(state.metadata.nodes.length)} · ${state.version || 'sing-box'}` : nodeCount(state.metadata.nodes.length);
    $('sidebar-version').textContent = state.version ? `sing-box ${state.version}` : 'sing-box';
    $('setting-version').textContent = state.version || t('尚未启动检测', 'Available after startup');
    $('setting-config').textContent = state.metadata.configPath;
    $('setting-executable').textContent = state.metadata.executablePath;
    $('setting-http').textContent = `127.0.0.1:${state.metadata.httpPort}`;
    $('setting-socks').textContent = state.metadata.socksPort ? `127.0.0.1:${state.metadata.socksPort}` : t('未配置', 'Not configured');
    $('setting-api').textContent = `127.0.0.1:${state.metadata.controllerPort}`;
    $('setting-manager').textContent = location.origin;
    $('setting-pid').textContent = state.pid ?? t('未运行', 'Not running');
    $('setting-proxy').textContent = state.proxy.available === false ? t('状态读取失败', 'Status unavailable') : state.proxy.owned ? t('由本管理器控制', 'Controlled by this manager') : state.proxy.recoveryPending ? t('存在恢复记录', 'Recovery pending') : state.proxy.enabled ? t('由系统或其他软件控制', 'Controlled by Windows or another app') : t('未启用', 'Disabled');
    renderNodes();
    routingUI?.render(state, { busy: locked, offline: !connected });
    subscriptionUI?.render(state, { busy: locked, offline: !connected });
  }
  function renderLogs(force = false) {
    const level = $('log-level').value;
    const signature = `${document.documentElement.lang}:${entries.at(-1)?.id ?? 0}:${entries.length}:${level}`;
    if (!force && signature === logSignature) return;
    logSignature = signature;
    const visible = entries.filter(entry => level === 'all' || entry.level === level);
    const surface = $('log-surface'); const previousTop = surface.scrollTop;
    $('log-entries').replaceChildren(...visible.map(entry => {
      const row = element('div', `log-entry ${entry.level.toLowerCase()}`);
      const message = element('span', 'log-message', window.managerI18n.log(entry.message));
      if (message.textContent !== entry.message) message.title = entry.message;
      row.append(element('time', 'log-time', new Date(entry.time).toLocaleTimeString(document.documentElement.lang, { hour12: false })), element('span', 'log-level', entry.level), message);
      return row;
    }));
    $('empty-logs').hidden = visible.length > 0;
    $('empty-logs').textContent = entries.length ? t('没有匹配的日志', 'No matching log entries') : t('尚无运行日志');
    $('log-count').textContent = t(`${visible.length} 条`, `${visible.length} ${visible.length === 1 ? 'entry' : 'entries'}`);
    if (paused) surface.scrollTop = previousTop;
    else if (view === 'logs') surface.scrollTop = surface.scrollHeight;
  }
  async function refresh() {
    if (fetching || exited) return;
    fetching = true;
    try {
      const [next, logs] = await Promise.all([api('/api/state'), api(`/api/logs?after=${after}`)]);
      disconnected = false; updateState(next);
      entries.push(...logs.entries); entries = entries.slice(-600); after = logs.latest;
      render(); renderLogs();
    } catch { disconnected = true; render(); }
    finally { fetching = false; }
  }
  document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => { if (button.dataset.view === 'nodes') void showNodes(); else showView(button.dataset.view); }));
  document.querySelectorAll('button[data-mode]').forEach(button => button.addEventListener('click', () => action('/api/mode', { mode: button.dataset.mode }, t('代理模式已更新', 'Proxy mode updated'))));
  document.querySelectorAll('.test-all').forEach(button => button.addEventListener('click', () => action('/api/test')));
  $('power-button').addEventListener('click', () => action(state?.pid ? '/api/stop' : '/api/start'));
  $('restart-button').addEventListener('click', () => action('/api/restart', {}, t('代理已重启', 'Proxy restarted')));
  $('proxy-toggle').addEventListener('change', event => action('/api/proxy', { enabled: event.target.checked }));
  $('restore-proxy').addEventListener('click', () => action('/api/restore-proxy', {}, t('系统代理恢复操作已完成', 'System proxy recovery complete')));
  async function updatePolicySetting(mutator, message) {
    if (!state?.policy) return;
    const nextPolicy = structuredClone(state.policy);
    nextPolicy.enabled = true;
    mutator(nextPolicy);
    await action('/api/policy', { policy: nextPolicy }, message);
  }
  $('startup-toggle').addEventListener('change', event => action('/api/startup', { enabled: event.target.checked }, t('登录自启设置已更新', 'Startup settings updated')));
  $('notify-toggle').addEventListener('change', event => updatePolicySetting(p => { p.notifications = { ...p.notifications, desktop: event.target.checked }; }, event.target.checked ? t('已开启切换桌面通知', 'Node switch notifications enabled') : t('已静音桌面通知', 'Desktop notifications muted')));
  $('test-notify').addEventListener('click', () => action('/api/notify/test', {}, t('已发送测试桌面通知', 'Test notification sent')));
  $('skip-exhausted-toggle').addEventListener('change', event => updatePolicySetting(p => { p.skipExhaustedSubscriptions = event.target.checked; }, t('已更新耗尽订阅避让设置', 'Subscription data limit settings updated')));
  $('exclude-info-toggle').addEventListener('change', event => updatePolicySetting(p => { p.excludeInfoNodes = event.target.checked; }, t('已更新伪节点过滤设置', 'Node filter updated')));
  $('bypass-domains').addEventListener('input', () => { bypassDirty = $('bypass-domains').value !== (state?.bypassDomains ?? []).join('\n'); render(); });
  $('discard-bypass').addEventListener('click', () => { bypassDirty = false; render(); notice(t('已放弃直连域名修改', 'Changes to proxy exceptions discarded')); });
  $('bypass-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!bypassDirty || pendingAction || disconnected || exited) return;
    const domains = $('bypass-domains').value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    if (await action('/api/bypass', { domains }, t('直连域名已保存', 'Proxy exceptions saved'))) { bypassDirty = false; render(); }
  });
  window.addEventListener('beforeunload', event => { if (bypassDirty || routingUI?.isDirty()) { event.preventDefault(); event.returnValue = ''; } });
  $('exit-manager').addEventListener('click', () => action('/api/exit'));
  $('open-nodes').addEventListener('click', () => { void showNodes(); });
  $('view-all').addEventListener('click', () => { void showNodes(); });
  $('activate-inspected').addEventListener('click', () => { if (inspected) void subscriptionUI.activate(inspected.id); });
  $('open-logs').addEventListener('click', () => showView('logs'));
  $('select-auto').addEventListener('click', () => { const name = state?.metadata.automatic.find(entry => state.metadata.members.includes(entry)); if (name) action('/api/select', { name }, t('已选择自动节点组', 'Auto-select group selected')); });
  $('node-search').addEventListener('input', renderNodes);
  $('node-sort').addEventListener('change', renderNodes);
  $('log-level').addEventListener('change', () => renderLogs(true));
  function renderPauseButton() {
    const button = $('pause-logs');
    button.setAttribute('aria-pressed', String(paused));
    button.title = paused ? t('继续自动滚动', 'Resume auto-scroll') : t('暂停自动滚动');
    button.setAttribute('aria-label', button.title);
  }
  $('pause-logs').addEventListener('click', () => {
    paused = !paused;
    renderPauseButton();
    if (!paused) renderLogs(true);
  });
  $('clear-logs').addEventListener('click', () => { entries = []; renderLogs(true); notice(t('已清空当前日志视图', 'Log view cleared')); });
  $('dismiss-error').addEventListener('click', () => { dismissedError = errorMessage(); render(); });
  $('copy-address').addEventListener('click', async () => {
    if (!state) return;
    try { await navigator.clipboard.writeText(`http://127.0.0.1:${state.metadata.httpPort}`); notice(t('HTTP 代理地址已复制', 'HTTP proxy address copied')); }
    catch { notice(t('复制失败', 'Copy failed')); }
  });
  subscriptionUI = window.createSubscriptionUI({ api, notice, showView, nodes: showNodes, update: updateState, error: message => { actionError = message; dismissedError = ''; render(); } });
  routingUI = window.createRoutingUI({ api, notice, update: updateState, error: message => { actionError = message; dismissedError = ''; render(); } });
  groupsUI = window.createGroupsUI({ api, notice, update: updateState, error: message => { actionError = message; dismissedError = ''; render(); } });
  const sunPath = 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4';
  const moonPath = 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z';
  const theme = window.managerTheme;
  const skins = theme.skins;
  const skinById = Object.fromEntries(skins.map(skin => [skin.id, skin]));
  const skinGrid = $('skin-grid');
  const fontInput = $('font-input');
  const fontCombobox = $('font-combobox');
  const fontMenu = $('font-menu');
  const fontToggle = $('font-picker-toggle');
  const fontStatus = $('font-status');
  const checkMark = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5"/></svg>';
  const commonFonts = ['LXGW WenKai', 'Inter', 'Segoe UI', 'Segoe UI Variable', 'Microsoft YaHei UI', '微软雅黑', 'SimSun', '宋体', 'SimHei', '黑体', 'KaiTi', '楷体', 'FangSong', '仿宋', 'DengXian', '等线', 'Georgia', 'Times New Roman', 'Arial', 'Consolas', 'Cascadia Mono', 'Cascadia Code', 'Courier New', 'Trebuchet MS', 'Verdana', 'Tahoma'];
  const fontList = [];
  const seenFonts = new Set();
  let fontMenuOpen = false;
  let fontMenuHideTimer = 0;
  let fontActiveIndex = -1;
  let filteredFonts = [];
  function renderFontOptions(list) {
    for (const family of list) {
      const name = String(family ?? '').trim();
      if (!name || seenFonts.has(name)) continue;
      seenFonts.add(name);
      fontList.push(name);
    }
    if (fontMenuOpen) updateFontMenu();
  }
  function updateFontMenu(showAll = false) {
    const raw = fontInput.value.trim();
    const q = showAll ? '' : raw.toLowerCase();
    const activeFont = theme.font;
    const pool = activeFont && !seenFonts.has(activeFont) ? [activeFont, ...fontList] : fontList;
    filteredFonts = q ? pool.filter(name => name.toLowerCase().includes(q)) : [...pool];
    if (fontActiveIndex >= filteredFonts.length) fontActiveIndex = filteredFonts.length ? 0 : -1;
    const items = [];
    if (!filteredFonts.length && raw) {
      const empty = element('div', 'font-menu-empty', t(`按回车直接应用自定义字体「${raw}」`, `Press Enter to use “${raw}”`));
      items.push(empty);
    } else {
      filteredFonts.forEach((family, idx) => {
        const option = element('button', 'font-option');
        option.type = 'button';
        option.role = 'option';
        option.id = `font-opt-${idx}`;
        option.dataset.font = family;
        const selected = family.toLowerCase() === activeFont.toLowerCase();
        option.setAttribute('aria-selected', String(selected));
        if (idx === fontActiveIndex) option.classList.add('highlighted');
        const label = element('span', 'font-option-name', family);
        label.style.fontFamily = `"${family}", var(--font-ui)`;
        const preview = element('span', 'font-option-preview', 'Aa 永');
        preview.style.fontFamily = `"${family}", var(--font-ui)`;
        const mark = element('span', 'font-option-check');
        if (selected) mark.innerHTML = checkMark;
        option.append(label, preview, mark);
        option.addEventListener('mousedown', event => event.preventDefault());
        option.addEventListener('click', () => {
          fontInput.value = family;
          applyFont();
          closeFontMenu();
          fontInput.focus();
        });
        items.push(option);
      });
    }
    fontMenu.replaceChildren(...items);
  }
  function openFontMenu(showAll = false) {
    clearTimeout(fontMenuHideTimer);
    fontMenuOpen = true;
    const activeIdx = fontList.findIndex(name => name.toLowerCase() === theme.font.toLowerCase());
    fontActiveIndex = activeIdx >= 0 ? activeIdx : 0;
    updateFontMenu(showAll);
    fontMenu.hidden = false;
    fontCombobox.classList.add('open');
    fontInput.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => {
      if (!fontMenuOpen) return;
      fontMenu.classList.add('open');
      const current = fontMenu.querySelector('[aria-selected="true"]') ?? fontMenu.querySelector('.highlighted');
      if (current) current.scrollIntoView({ block: 'nearest' });
    });
  }
  function closeFontMenu(immediate = false) {
    if (!fontMenuOpen && fontMenu.hidden) return;
    fontMenuOpen = false;
    fontActiveIndex = -1;
    fontCombobox.classList.remove('open');
    fontMenu.classList.remove('open');
    fontInput.setAttribute('aria-expanded', 'false');
    fontInput.removeAttribute('aria-activedescendant');
    clearTimeout(fontMenuHideTimer);
    if (immediate) { fontMenu.hidden = true; return; }
    const finish = () => { if (!fontMenuOpen) fontMenu.hidden = true; };
    fontMenu.addEventListener('transitionend', event => { if (event.propertyName === 'opacity') finish(); }, { once: true });
    fontMenuHideTimer = window.setTimeout(finish, 200);
  }
  function setFontHighlight(nextIdx) {
    if (!filteredFonts.length) return;
    fontActiveIndex = (nextIdx + filteredFonts.length) % filteredFonts.length;
    const opts = fontMenu.querySelectorAll('.font-option');
    opts.forEach((opt, i) => opt.classList.toggle('highlighted', i === fontActiveIndex));
    const active = opts[fontActiveIndex];
    if (active) {
      fontInput.setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView({ block: 'nearest' });
    }
  }
  renderFontOptions(commonFonts);
  function renderSkins() {
    skinGrid.replaceChildren();
    for (const skin of skins) {
      const card = element('button', 'skin-card');
      card.type = 'button';
      card.dataset.skinCard = skin.id;
      card.setAttribute('aria-pressed', 'false');
      const swatches = element('span', 'skin-swatches');
      for (const color of skin.swatches) {
        const chip = element('span');
        chip.style.background = color;
        swatches.append(chip);
      }
      const name = element('span', 'skin-card-name', t(skin.name, skin.en));
      if (document.documentElement.lang !== 'en') name.append(element('small', '', skin.en));
      const sample = element('span', 'skin-card-sample', t('代理运行中 Aa', 'Proxy Aa'));
      sample.style.fontFamily = theme.fontOf(skin.id);
      const check = element('span', 'skin-card-check');
      check.innerHTML = checkMark;
      card.append(swatches, name, sample, element('span', 'skin-card-meta', t(skin.note, skin.noteEn)), check);
      card.addEventListener('click', () => theme.setSkin(skin.id, card));
      skinGrid.append(card);
    }
  }
  let lastRenderedMode = theme.effective;
  function renderTheme() {
    const preference = theme.preference;
    const effective = theme.effective;
    const skin = skinById[theme.skin] ?? skins[0];
    const next = effective === 'dark' ? t('切换到浅色模式', 'Switch to light mode') : t('切换到深色模式', 'Switch to dark mode');
    $('appearance-mode').dataset.pref = preference;
    for (const button of document.querySelectorAll('button[data-mode-pref]')) button.setAttribute('aria-pressed', String(button.dataset.modePref === preference));
    for (const card of skinGrid.children) card.setAttribute('aria-pressed', String(card.dataset.skinCard === theme.skin));
    const mode = (preference === 'system' ? t('跟随系统') + ' · ' : '') + (effective === 'dark' ? t('深色') : t('浅色'));
    $('theme-status').textContent = `${t(skin.name, skin.en)} · ${mode}${theme.font ? ` · ${theme.font}` : ''}`;
    $('theme-quick').title = next;
    $('theme-quick').setAttribute('aria-label', next);
    $('theme-quick-path').setAttribute('d', effective === 'dark' ? sunPath : moonPath);
    if (effective !== lastRenderedMode) {
      lastRenderedMode = effective;
      const quick = $('theme-quick');
      quick.classList.remove('theme-icon-swap');
      void quick.offsetWidth;
      quick.classList.add('theme-icon-swap');
    }
    if (document.activeElement !== fontInput) fontInput.value = theme.font;
    fontStatus.textContent = theme.font
      ? t(`当前使用「${theme.font}」。点击「跟随主题」恢复按语言自动切换字体。`, `Using “${theme.font}”. Select “Use theme font” to switch fonts with the language.`)
      : t('中文使用霞鹜文楷，英文使用 Inter。两款字体均可离线使用。', 'English uses Inter and Chinese uses LXGW WenKai. Both fonts work offline.');
  }
  $('theme-quick').addEventListener('animationend', () => $('theme-quick').classList.remove('theme-icon-swap'));
  const appearanceDialog = $('appearance-dialog');
  const openAppearance = () => { renderTheme(); if (!appearanceDialog.open) appearanceDialog.showModal(); };
  function applyFont() {
    theme.setFont(fontInput.value);
    renderTheme();
  }
  for (const button of document.querySelectorAll('button[data-mode-pref]')) button.addEventListener('click', () => theme.set(button.dataset.modePref, button));
  $('theme-quick').addEventListener('click', event => theme.toggle(event.currentTarget));
  $('appearance-quick').addEventListener('click', openAppearance);
  $('open-appearance').addEventListener('click', openAppearance);
  $('close-appearance').addEventListener('click', () => appearanceDialog.close());
  $('close-appearance-done').addEventListener('click', () => appearanceDialog.close());
  appearanceDialog.addEventListener('close', () => closeFontMenu(true));
  appearanceDialog.addEventListener('click', event => {
    if (fontMenuOpen && !fontCombobox.contains(event.target)) closeFontMenu();
    if (event.target !== appearanceDialog) return;
    const rect = appearanceDialog.getBoundingClientRect();
    const outside = event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
    if (outside) appearanceDialog.close();
  });
  fontToggle.addEventListener('mousedown', event => event.preventDefault());
  fontToggle.addEventListener('click', () => {
    if (fontMenuOpen) closeFontMenu();
    else { fontInput.focus(); openFontMenu(true); }
  });
  fontInput.addEventListener('focus', () => { if (!fontMenuOpen) openFontMenu(true); });
  fontInput.addEventListener('blur', () => { if (fontMenuOpen) closeFontMenu(); });
  fontInput.addEventListener('input', () => {
    if (!fontMenuOpen) openFontMenu(false);
    else { fontActiveIndex = 0; updateFontMenu(false); }
  });
  fontInput.addEventListener('change', applyFont);
  fontInput.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!fontMenuOpen) openFontMenu(true);
      else setFontHighlight(fontActiveIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!fontMenuOpen) openFontMenu(true);
      else setFontHighlight(fontActiveIndex - 1);
    } else if (event.key === 'Escape' && fontMenuOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeFontMenu();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (fontMenuOpen && fontActiveIndex >= 0 && filteredFonts[fontActiveIndex]) {
        fontInput.value = filteredFonts[fontActiveIndex];
      }
      applyFont();
      closeFontMenu();
    }
  });
  $('font-reset').addEventListener('click', () => { fontInput.value = ''; applyFont(); closeFontMenu(); });
  $('font-detect').addEventListener('click', async () => {
    if (typeof window.queryLocalFonts !== 'function') {
      fontStatus.textContent = t('当前浏览器不支持读取字体列表，可以直接输入字体名称。', 'This browser cannot list installed fonts. Type a font name instead.');
      return;
    }
    try {
      fontStatus.textContent = t('正在读取本机字体…', 'Finding local fonts…');
      const fonts = await window.queryLocalFonts();
      const families = [...new Set(fonts.map(font => font.family))].sort((a, b) => a.localeCompare(b, document.documentElement.lang));
      renderFontOptions(families);
      fontStatus.textContent = t(`已读取 ${families.length} 个字体族，可在下拉列表中挑选或输入筛选。`, `Found ${families.length} font families. Choose one or type to filter.`);
      openFontMenu(true);
    } catch {
      fontStatus.textContent = t('未获得字体访问权限。可直接输入字体名称，例如 微软雅黑。', 'Font access was denied. Type a font name, such as Segoe UI.');
    }
  });
  window.addEventListener('themechange', renderTheme);
  $('language-toggle').addEventListener('click', () => {
    window.managerI18n.toggle();
    nodeSignature = groupSignature = '';
    renderSkins();
    renderTheme();
    renderPauseButton();
    showView(view);
    if (view !== 'logs') renderLogs();
    render();
  });
  renderSkins();
  renderTheme();
  window.renderIcons(); showView('overview'); void refresh();
  setInterval(() => { void refresh(); }, 1800);
  setInterval(() => { if (state?.phase === 'running' && state.startedAt && !exited) $('service-detail').textContent = t('已运行 ', 'Uptime ') + duration(state.startedAt); }, 1000);
})();
