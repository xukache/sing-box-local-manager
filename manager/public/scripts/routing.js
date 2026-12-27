window.createRoutingUI = options => {
  const { t, groupName } = window.managerI18n;
  const $ = id => document.getElementById(id);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const icon = name => { const node = el('i'); node.dataset.icon = name; return node; };
  const ruleTypeLabel = type => ({
    domain_suffix: t('域名后缀', 'Domain suffix'),
    domain: t('精确域名', 'Exact domain'),
    domain_keyword: t('关键词', 'Keyword'),
    ip_cidr: t('IP 段', 'IP range'),
  })[type] ?? type;
  const englishPresets = {
    ai: { name: 'AI services', description: 'OpenAI, ChatGPT, Claude, Gemini, Antigravity, Cursor, Perplexity, Hugging Face and more' },
    google: { name: 'Google services', description: 'Search, Gmail, Cloud, Chrome, Android and shared Google resources' },
    github: { description: 'Repositories, raw files, releases, Pages and container images' },
    telegram: { description: 'Telegram apps, web client, links and core IP ranges' },
    youtube: { description: 'Video playback, thumbnails and short links' },
    twitter: { description: 'X / Twitter, its image CDN and short links' },
    dev: { name: 'Developer & community sites', description: 'Docker, Stack Overflow, Reddit, Discord, Wikipedia, Medium, Vercel, Notion and more' },
  };
  const presetName = meta => t(meta.name, englishPresets[meta.id]?.name ?? meta.name);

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
  let testResult = null;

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
      const name = groupName(group);
      list.push({ value: group.id, label: group.id === policy.defaultGroupId ? name + t('（默认）', ' (default)') : name });
    }
    list.push({ value: 'direct', label: t('直连（国内网络）', 'Direct') });
    list.push({ value: 'reject', label: t('拦截（拒绝访问）', 'Block') });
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
    testResult = null;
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
    $('presets-count').textContent = t(`已启用 ${enabledCount} / ${presets.length}`, `${enabledCount} of ${presets.length} enabled`);
    $('preset-grid').replaceChildren(...presets.map((entry, index) => {
      const meta = catalogById.get(entry.id) ?? { id: entry.id, name: entry.id, description: '', domainCount: 0, ipCount: 0 };
      const card = el('article', `preset-card${entry.enabled ? ' enabled' : ''}`);
      const head = el('div', 'preset-card-head');
      const title = el('div', 'preset-card-title');
      const name = presetName(meta);
      const count = `${meta.domainCount}${meta.ipCount ? `+${meta.ipCount}` : ''}`;
      title.append(el('strong', '', name), el('span', 'rule-type-badge', t(`${count} 项`, `${count} rules`)));
      const sw = el('label', 'switch');
      const input = el('input');
      input.type = 'checkbox';
      input.setAttribute('role', 'switch');
      input.setAttribute('aria-label', t(`启用预设 ${name}`, `Enable ${name} preset`));
      input.checked = Boolean(entry.enabled);
      input.disabled = locked;
      input.addEventListener('change', () => {
        entry.enabled = input.checked;
        markDirty();
        $('preset-grid').children[index].querySelector('input').focus({ preventScroll: true });
      });
      sw.append(input, el('span'));
      head.append(title, sw);
      const desc = el('p', 'preset-card-desc', t(meta.description, englishPresets[meta.id]?.description ?? meta.description));
      const foot = el('div', 'preset-card-foot');
      foot.append(el('span', 'muted', t('出口节点组', 'Route to')));
      const select = el('select');
      select.setAttribute('aria-label', t(`${name} 出口节点组`, `Route for ${name}`));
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
    $('rules-count').textContent = t(`${rules.length} 条`, String(rules.length));
    $('no-custom-rules').hidden = rules.length > 0;
    $('custom-rule-list').replaceChildren(...rules.map((rule, index) => {
      const row = el('div', `rule-row${rule.enabled ? '' : ' disabled'}`);
      const sw = el('label', 'switch');
      const toggle = el('input');
      toggle.type = 'checkbox';
      toggle.setAttribute('role', 'switch');
      toggle.setAttribute('aria-label', t(`启用规则 ${rule.value}`, `Enable rule for ${rule.value}`));
      toggle.checked = rule.enabled !== false;
      toggle.disabled = locked;
      toggle.addEventListener('change', () => {
        rule.enabled = toggle.checked;
        markDirty(index);
        $('custom-rule-list').children[index].querySelector('input').focus({ preventScroll: true });
      });
      sw.append(toggle, el('span'));

      const badge = el('span', 'rule-type-badge', ruleTypeLabel(rule.type));
      const main = el('div', 'rule-main');
      main.append(el('code', 'rule-value', rule.value));
      if (rule.note) main.append(el('span', 'rule-note', rule.note));

      const select = el('select', 'rule-target-select');
      select.setAttribute('aria-label', t(`规则 ${rule.value} 出口`, `Route for ${rule.value}`));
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
        mkBtn('arrowUp', t('上移优先级', 'Move up'), () => move(-1), index === 0),
        mkBtn('arrowDown', t('下移优先级', 'Move down'), () => move(1), index === rules.length - 1),
        mkBtn('edit', t('编辑规则', 'Edit rule'), event => openRuleDialog(rule, event.currentTarget), false, 'edit-rule'),
        mkBtn('trash', t('删除规则', 'Delete rule'), event => {
          pendingDelete = { rule, trigger: event.currentTarget, changed: false };
          const group = policy.groups.find(group => group.id === rule.target);
          const target = group ? groupName(group) : select.selectedOptions[0].textContent;
          $('delete-rule-value').textContent = rule.value;
          $('delete-rule-meta').textContent = `${ruleTypeLabel(rule.type)} → ${target}`;
          $('delete-rule-hint').textContent = t('确认后从列表移除，点击「保存并应用」后生效。', 'This removes the rule from your draft. Click “Save & apply” to make the change take effect.');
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
      $('delete-rule-hint').textContent = t('这条规则已发生变化，请关闭窗口后重新核对。', 'This rule has changed. Close this dialog and review the rule again.');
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
    $('rule-dialog-title').textContent = existing ? t('编辑规则', 'Edit rule') : t('添加规则', 'Add rule');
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
      ? t('白名单走代理：未命中下方规则的流量全部直连国内网络，仅需 VPN 的特殊站点走代理。', 'Only matching traffic uses the proxy. All other traffic connects directly.')
      : t('黑名单直连：命中下方规则优先执行，国内库（geosite-cn / geoip-cn）直连，其余走默认代理组。', 'Rules take priority. Otherwise, destinations in China (geosite-cn / geoip-cn) connect directly and all others use the default group.');
    const saveStatus = saving
      ? t('正在校验并应用…', 'Checking and applying…')
      : dirty
        ? (state.phase === 'running' ? t('未保存 · 应用时会重启内核', 'Unsaved · Applying restarts sing-box') : t('有未保存修改', 'Unsaved changes'))
        : state.policy?.enabled
          ? (state.phase === 'running' ? t('已应用生效', 'Applied') : t('已保存 · 启动后生效', 'Saved · Applies on start'))
          : t('未启用自定义路由（保存后启用）', 'Save to enable custom routing');
    const saveLabel = saving ? t('正在应用…', 'Applying…') : t('保存并应用', 'Save & apply');
    if ($('routing-dirty-status').textContent !== saveStatus) $('routing-dirty-status').textContent = saveStatus;
    $('save-routing').disabled = locked || (!dirty && Boolean(state.policy?.enabled));
    $('save-routing').querySelector('span').textContent = saveLabel;
    $('discard-routing').disabled = locked || !dirty;
    $('add-rule').disabled = locked;
    $('route-test-submit').disabled = offline;
    if (pendingDelete) $('confirm-delete-rule').disabled = locked || pendingDelete.changed;
    $('save-rules').hidden = !dirty;
    $('save-rules').disabled = locked;
    $('save-rules').textContent = saveLabel;
    $('save-rules').title = state.phase === 'running'
      ? t('保存并重启内核，连接可能短暂中断', 'Save and restart sing-box. Connections may briefly drop.')
      : t('保存后将在启动时生效', 'Changes apply when the proxy starts.');

    const nextSig = JSON.stringify([document.documentElement.lang, policy, state.presets, locked, dirty]);
    if (nextSig !== signature) {
      // The row handlers reference this exact draft. Keep both until a render replaces them.
      if (!dirty) draft = structuredClone(policy);
      signature = nextSig;
      renderPresets(draft, locked);
      renderRules(draft, locked);
      if (testResult) renderTestResult(testResult);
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
    options.notice(t('已放弃未保存的路由修改', 'Routing changes discarded'));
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
        options.notice(t('路由已保存，正在重新获取状态', 'Routing saved. Refreshing status…'));
        return;
      }
      options.update(next);
      options.notice(next.phase === 'running' ? t('路由已保存并生效', 'Routing saved and applied') : t('路由已保存，启动后生效', 'Routing saved. Changes apply when the proxy starts.'));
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

  function renderTestResult(result) {
    const panel = $('route-test-result');
    panel.hidden = false;
    panel.className = `route-test-result ${result.action}`;
    const action = {
      proxy: t('走代理', 'Proxy'),
      direct: t('直连', 'Direct'),
      reject: t('拦截', 'Block'),
      bypass: t('系统绕过', 'System bypass'),
    }[result.action] ?? result.action;
    const target = groupName({ id: result.target, name: result.targetLabel });
    const badge = el('span', `route-badge ${result.action}`, t(`${action} · ${target}`, result.action === 'proxy' ? `${action} · ${target}` : action));
    const { rule } = result;
    const details = {
      system: 'Local or private address',
      bypass: 'Windows proxy exception. Traffic bypasses sing-box.',
      custom: rule ? `Custom rule (${ruleTypeLabel(rule.type)})${rule.note ? ` · ${rule.note}` : ''}` : 'Custom rule',
      preset: `Preset · ${englishPresets[result.presetId]?.name ?? result.presetName ?? result.presetId}`,
      fallback: result.action === 'proxy' ? 'Default route unless geosite-cn or geoip-cn matches' : 'Default route. No rule matched.',
    };
    const detail = el('span', '', t(result.ruleLabel, details[result.source] ?? result.ruleLabel));
    const matched = el('code', '', `${result.input}${result.matched && result.matched !== result.input && result.matched !== 'final' ? ` ⇐ ${result.matched}` : ''}`);
    panel.replaceChildren(badge, matched, detail);
  }

  $('route-test-input').addEventListener('input', invalidateTest);
  $('route-test-form').addEventListener('submit', async event => {
    event.preventDefault();
    const input = $('route-test-input').value.trim();
    if (!input || offline) return;
    const request = ++testRequest;
    try {
      const policy = draft;
      const result = await options.api('/api/policy/test', { input, policy });
      if (request !== testRequest) return;
      testResult = {
        ...result,
        rule: policy?.rules.find(item => item.id === result.ruleId),
        presetName: state.presets?.find(item => item.id === result.presetId)?.name,
      };
      renderTestResult(testResult);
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
      errEl.textContent = t('请填写匹配值。', 'Enter a value to match.');
      errEl.hidden = false;
      return;
    }
    const normalizedValue = (type === 'domain' || type === 'domain_suffix')
      ? rawValue.toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^\*\./, '').replace(/^\./, '')
      : rawValue;
    if (!normalizedValue) {
      errEl.textContent = t('匹配值格式无效。', 'Enter a valid match value.');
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
    if (editingRuleId) dialogOpener = $('custom-rule-list').children[index]?.querySelector('.edit-rule');
  });

  return {
    render,
    isDirty: () => dirty,
  };
};
