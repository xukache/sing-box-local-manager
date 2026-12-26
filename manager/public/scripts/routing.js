window.createRoutingUI = options => {
  const $ = id => document.getElementById(id);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const icon = name => { const node = el('i'); node.dataset.icon = name; return node; };
  const ruleTypeLabels = {
    domain_suffix: '域名后缀',
    domain: '精确域名',
    domain_keyword: '关键词',
    ip_cidr: 'IP 段',
  };
  const actionLabels = {
    proxy: '走代理',
    direct: '直连',
    reject: '拦截',
    bypass: '系统绕过',
  };

  let state = null;
  let draft = null;
  let dirty = false;
  let saving = false;
  let offline = false;
  let blocked = false;
  let editingRuleId = null;
  let dialogOpener = null;
  let signature = '';
  const deleteDialog = $('delete-rule-dialog');
  let pendingDelete = null;
  let testRequest = 0;

  function basePolicy(nextState) {
    if (nextState?.policy) return nextState.policy;
    return {
      schemaVersion: 1,
      enabled: true,
      defaultPolicy: 'direct',
      ignoreSubscriptionRules: true,
      enabledSubscriptionIds: nextState?.subscriptions?.map(item => item.id) ?? [],
      defaultGroupId: 'default-proxy',
      excludeInfoNodes: true,
      skipExhaustedSubscriptions: true,
      notifications: { desktop: true },
      presets: (nextState?.presets ?? []).map(item => ({ id: item.id, enabled: false, target: 'default-proxy' })),
      rules: [],
      groups: [],
    };
  }

  function targetOptions(policy) {
    const list = [];
    for (const group of policy.groups ?? []) {
      list.push({ value: group.id, label: group.id === policy.defaultGroupId ? `${group.name}（默认）` : group.name });
    }
    list.push({ value: 'direct', label: '直连（国内网络）' });
    list.push({ value: 'reject', label: '拦截（拒绝访问）' });
    return list;
  }

  function populateSelect(select, policy, currentValue) {
    const opts = targetOptions(policy);
    select.replaceChildren(...opts.map(item => {
      const opt = el('option', '', item.label);
      opt.value = item.value;
      return opt;
    }));
    select.value = opts.some(item => item.value === currentValue) ? currentValue : (opts[0]?.value ?? 'direct');
  }

  function invalidateTest() {
    testRequest++;
    $('route-test-result').hidden = true;
  }

  function markDirty(ruleIndex = -1) {
    invalidateTest();
    draft.enabled = true;
    dirty = JSON.stringify(draft) !== JSON.stringify(state.policy);
    render(state);
    const changed = $('custom-rule-list').children[ruleIndex];
    if (changed) changed.classList.add('rule-changed');
  }

  function renderPresets(policy, locked) {
    const catalogById = new Map((state?.presets ?? []).map(item => [item.id, item]));
    const presets = policy.presets ?? [];
    const enabledCount = presets.filter(item => item.enabled).length;
    $('presets-count').textContent = `已启用 ${enabledCount} / ${presets.length}`;
    $('preset-grid').replaceChildren(...presets.map((entry, index) => {
      const meta = catalogById.get(entry.id) ?? { id: entry.id, name: entry.id, description: '', domainCount: 0, ipCount: 0 };
      const card = el('article', `preset-card${entry.enabled ? ' enabled' : ''}`);
      const head = el('div', 'preset-card-head');
      const title = el('div', 'preset-card-title');
      title.append(el('strong', '', meta.name), el('span', 'rule-type-badge', `${meta.domainCount}${meta.ipCount ? `+${meta.ipCount}` : ''} 项`));
      const sw = el('label', 'switch');
      const input = el('input');
      input.type = 'checkbox';
      input.setAttribute('role', 'switch');
      input.setAttribute('aria-label', `启用预设 ${meta.name}`);
      input.checked = Boolean(entry.enabled);
      input.disabled = locked;
      input.addEventListener('change', () => {
        entry.enabled = input.checked;
        markDirty();
        $('preset-grid').children[index].querySelector('input').focus({ preventScroll: true });
      });
      sw.append(input, el('span'));
      head.append(title, sw);
      const desc = el('p', 'preset-card-desc', meta.description);
      const foot = el('div', 'preset-card-foot');
      foot.append(el('span', 'muted', '出口节点组'));
      const select = el('select');
      select.setAttribute('aria-label', `${meta.name} 出口节点组`);
      populateSelect(select, policy, entry.target);
      select.disabled = locked || !entry.enabled;
      select.addEventListener('change', () => {
        entry.target = select.value;
        markDirty();
        $('preset-grid').children[index].querySelector('select').focus({ preventScroll: true });
      });
      foot.append(select);
      card.append(head, desc, foot);
      return card;
    }));
  }

  function renderRules(policy, locked) {
    const rules = policy.rules ?? [];
    $('rules-count').textContent = `${rules.length} 条`;
    $('no-custom-rules').hidden = rules.length > 0;
    $('custom-rule-list').replaceChildren(...rules.map((rule, index) => {
      const row = el('div', `rule-row${rule.enabled ? '' : ' disabled'}`);
      const sw = el('label', 'switch');
      const toggle = el('input');
      toggle.type = 'checkbox';
      toggle.setAttribute('role', 'switch');
      toggle.setAttribute('aria-label', `启用规则 ${rule.value}`);
      toggle.checked = rule.enabled !== false;
      toggle.disabled = locked;
      toggle.addEventListener('change', () => {
        rule.enabled = toggle.checked;
        markDirty(index);
        $('custom-rule-list').children[index].querySelector('input').focus({ preventScroll: true });
      });
      sw.append(toggle, el('span'));

      const badge = el('span', 'rule-type-badge', ruleTypeLabels[rule.type] ?? rule.type);
      const main = el('div', 'rule-main');
      main.append(el('code', 'rule-value', rule.value));
      if (rule.note) main.append(el('span', 'rule-note', rule.note));

      const select = el('select', 'rule-target-select');
      select.setAttribute('aria-label', `规则 ${rule.value} 出口`);
      populateSelect(select, policy, rule.target);
      select.disabled = locked;
      select.addEventListener('change', () => {
        rule.target = select.value;
        markDirty(index);
        $('custom-rule-list').children[index].querySelector('select').focus({ preventScroll: true });
      });

      const actions = el('div', 'rule-row-actions');
      const mkBtn = (iconName, label, fn, disabled = false, extraClass = '') => {
        const btn = el('button', `icon-button${extraClass ? ` ${extraClass}` : ''}`);
        btn.type = 'button';
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.disabled = locked || disabled;
        btn.append(icon(iconName));
        btn.addEventListener('click', fn);
        return btn;
      };
      const move = offset => {
        rules.splice(index, 1);
        rules.splice(index + offset, 0, rule);
        markDirty(index + offset);
        const buttons = $('custom-rule-list').children[index + offset].querySelectorAll('button');
        const next = buttons[offset < 0 ? 0 : 1];
        (next.disabled ? buttons[offset < 0 ? 1 : 0] : next).focus();
      };
      actions.append(
        mkBtn('arrowUp', '上移优先级', () => move(-1), index === 0),
        mkBtn('arrowDown', '下移优先级', () => move(1), index === rules.length - 1),
        mkBtn('edit', '编辑规则', event => openRuleDialog(rule, event.currentTarget)),
        mkBtn('trash', '删除规则', event => {
          pendingDelete = { rule, trigger: event.currentTarget, changed: false };
          const target = policy.groups.find(group => group.id === rule.target)?.name ?? select.selectedOptions[0].textContent;
          $('delete-rule-value').textContent = rule.value;
          $('delete-rule-meta').textContent = `${ruleTypeLabels[rule.type]} → ${target}`;
          $('delete-rule-hint').textContent = '确认后从列表移除，点击「保存并应用」后生效。';
          $('confirm-delete-rule').disabled = false;
          deleteDialog.showModal();
        }, false, 'danger'),
      );

      row.append(sw, badge, main, select, actions);
      return row;
    }));
  }

  for (const id of ['cancel-delete-rule', 'close-delete-rule']) {
    $(id).addEventListener('click', () => deleteDialog.close());
  }
  deleteDialog.addEventListener('close', () => {
    if (deleteDialog.open || !pendingDelete) return;
    const { rule, trigger } = pendingDelete;
    pendingDelete = null;
    const index = draft.rules.findIndex(item => item.id === rule.id);
    const row = $('custom-rule-list').children[index];
    const button = trigger.isConnected ? trigger : row?.querySelector('.danger');
    (button ?? $('add-rule')).focus({ preventScroll: true });
  });
  $('confirm-delete-rule').addEventListener('click', () => {
    if (!pendingDelete || !deleteDialog.open || offline || blocked || saving) return;
    // A poll can replace or reorder the saved rules while the dialog is open.
    const { rule } = pendingDelete;
    const index = draft.rules.findIndex(item => item.id === rule.id);
    if (index < 0 || JSON.stringify(draft.rules[index]) !== JSON.stringify(rule)) {
      pendingDelete.changed = true;
      $('delete-rule-hint').textContent = '这条规则已发生变化，请关闭窗口后重新核对。';
      $('confirm-delete-rule').disabled = true;
      return;
    }
    pendingDelete = null;
    deleteDialog.close();
    draft.rules.splice(index, 1);
    markDirty();
    const rows = $('custom-rule-list').children;
    const next = rows[index] ?? rows[index - 1];
    (next?.querySelector('input') ?? $('add-rule')).focus({ preventScroll: true });
  });

  function openRuleDialog(existing, trigger) {
    if (!draft) return;
    editingRuleId = existing?.id ?? null;
    dialogOpener = trigger ?? document.activeElement;
    $('rule-dialog-title').textContent = existing ? '编辑规则' : '添加规则';
    $('rule-type').value = existing?.type ?? 'domain_suffix';
    $('rule-value').value = existing?.value ?? '';
    populateSelect($('rule-target'), draft, existing?.target ?? draft.defaultGroupId);
    $('rule-note').value = existing?.note ?? '';
    $('rule-dialog-error').hidden = true;
    $('rule-dialog').showModal();
    $('rule-value').focus();
  }

  function render(next, flags = {}) {
    if (!next) return;
    state = next;
    offline = Boolean(flags.offline ?? offline);
    blocked = Boolean(flags.busy ?? blocked);
    const policy = dirty ? draft : basePolicy(next);
    const locked = offline || blocked || saving;
    const mode = policy.defaultPolicy === 'proxy' ? 'proxy' : 'direct';
    $('routing-default-mode').dataset.policy = mode;
    for (const btn of document.querySelectorAll('[data-default-policy]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.defaultPolicy === mode));
      btn.disabled = locked;
    }
    $('routing-policy-hint').textContent = mode === 'direct'
      ? '白名单走代理：未命中下方规则的流量全部直连国内网络，仅需 VPN 的特殊站点走代理。'
      : '黑名单直连：命中下方规则优先执行，国内库（geosite-cn / geoip-cn）直连，其余走默认代理组。';
    const saveStatus = saving
      ? '正在校验并应用…'
      : dirty
        ? (state.phase === 'running' ? '未保存 · 应用时会重启内核' : '有未保存修改')
        : state.policy?.enabled
          ? (state.phase === 'running' ? '已应用生效' : '已保存 · 启动后生效')
          : '未启用自定义路由（保存后启用）';
    if ($('routing-dirty-status').textContent !== saveStatus) $('routing-dirty-status').textContent = saveStatus;
    $('save-routing').disabled = locked || (!dirty && Boolean(state.policy?.enabled));
    $('save-routing').querySelector('span').textContent = saving ? '正在应用…' : '保存并应用';
    $('discard-routing').disabled = locked || !dirty;
    $('add-rule').disabled = locked;
    $('route-test-submit').disabled = offline;
    if (pendingDelete) $('confirm-delete-rule').disabled = locked || pendingDelete.changed;
    $('save-rules').hidden = !dirty;
    $('save-rules').disabled = locked;
    $('save-rules').textContent = saving ? '正在应用…' : '保存并应用';
    $('save-rules').title = state.phase === 'running' ? '保存并重启内核，连接可能短暂中断' : '保存后将在启动时生效';

    const nextSig = JSON.stringify([policy, state.presets, locked, dirty]);
    if (nextSig !== signature) {
      // The row handlers reference this exact draft. Keep both until a render replaces them.
      if (!dirty) draft = structuredClone(policy);
      signature = nextSig;
      renderPresets(draft, locked);
      renderRules(draft, locked);
      window.renderIcons();
    }
  }

  for (const btn of document.querySelectorAll('[data-default-policy]')) {
    btn.addEventListener('click', () => {
      if (!draft) return;
      draft.defaultPolicy = btn.dataset.defaultPolicy;
      markDirty();
    });
  }

  $('discard-routing').addEventListener('click', () => {
    invalidateTest();
    dirty = false;
    signature = '';
    render(state);
    options.notice('已放弃未保存的路由修改');
  });

  async function saveRouting() {
    if (!draft || saving || offline || blocked) return;
    saving = true;
    render(state);
    options.error('');
    try {
      // Group selections and subscriptions can change while these rules are being edited.
      const { defaultPolicy, presets, rules } = draft;
      const payload = { ...basePolicy(state), enabled: true, defaultPolicy, presets, rules };
      await options.api('/api/policy', { policy: payload });
      dirty = false;
      let next;
      try {
        next = await options.api('/api/state');
      } catch {
        // The write already succeeded. The next poll will refresh normalized fields.
        options.update({ ...state, policy: payload });
        options.notice('路由已保存，正在重新获取状态');
        return;
      }
      options.update(next);
      options.notice(next.phase === 'running' ? '路由已保存并生效' : '路由已保存，启动后生效');
    } catch (error) {
      options.error(error.message);
    } finally {
      saving = false;
      signature = '';
      if (state) render(state);
    }
  }
  $('save-routing').addEventListener('click', saveRouting);
  $('save-rules').addEventListener('click', saveRouting);

  $('route-test-input').addEventListener('input', invalidateTest);
  $('route-test-form').addEventListener('submit', async event => {
    event.preventDefault();
    const input = $('route-test-input').value.trim();
    if (!input || offline) return;
    const request = ++testRequest;
    try {
      const result = await options.api('/api/policy/test', { input, policy: draft });
      if (request !== testRequest) return;
      const panel = $('route-test-result');
      panel.hidden = false;
      panel.className = `route-test-result ${result.action}`;
      const badge = el('span', `route-badge ${result.action}`, `${actionLabels[result.action] ?? result.action} · ${result.targetLabel}`);
      const detail = el('span', '', `${result.ruleLabel}`);
      const matched = el('code', '', `${result.input}${result.matched && result.matched !== result.input && result.matched !== 'final' ? ` ⇐ ${result.matched}` : ''}`);
      panel.replaceChildren(badge, matched, detail);
    } catch (error) {
      if (request === testRequest) options.error(error.message);
    }
  });

  $('add-rule').addEventListener('click', event => openRuleDialog(null, event.currentTarget));
  $('close-rule-dialog').addEventListener('click', () => $('rule-dialog').close());
  $('cancel-rule-dialog').addEventListener('click', () => $('rule-dialog').close());
  $('rule-dialog').addEventListener('close', () => dialogOpener?.focus?.());

  $('rule-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!draft) return;
    const type = $('rule-type').value;
    const rawValue = $('rule-value').value.trim();
    const target = $('rule-target').value;
    const note = $('rule-note').value.trim();
    const errEl = $('rule-dialog-error');
    if (!rawValue) {
      errEl.textContent = '请填写匹配值。';
      errEl.hidden = false;
      return;
    }
    const normalizedValue = (type === 'domain' || type === 'domain_suffix')
      ? rawValue.toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^\*\./, '').replace(/^\./, '')
      : rawValue;
    if (!normalizedValue) {
      errEl.textContent = '匹配值格式无效。';
      errEl.hidden = false;
      return;
    }
    if (editingRuleId) {
      const targetRule = draft.rules.find(item => item.id === editingRuleId);
      if (targetRule) Object.assign(targetRule, { type, value: normalizedValue, target, note });
    } else {
      draft.rules.push({
        id: `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        enabled: true,
        type,
        value: normalizedValue,
        target,
        note,
      });
    }
    errEl.hidden = true;
    $('rule-dialog').close();
    const index = editingRuleId ? draft.rules.findIndex(item => item.id === editingRuleId) : draft.rules.length - 1;
    markDirty(index);
    if (editingRuleId) dialogOpener = $('custom-rule-list').children[index]?.querySelector('[aria-label="编辑规则"]');
  });

  return {
    render,
    isDirty: () => dirty,
  };
};
