window.createGroupsUI = options => {
  const { t, groupName, subscriptionName } = window.managerI18n;
  const $ = id => document.getElementById(id);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const icon = name => { const node = el('i'); node.dataset.icon = name; return node; };
  const strategyLabel = strategy => ({
    urltest: t('自动优选', 'Auto select'),
    fallback: t('故障转移', 'Failover'),
    selector: t('手动选择', 'Manual'),
    sticky: t('固定优先 · 智能故障转移', 'Sticky failover'),
  })[strategy] ?? strategy;
  const memberCount = count => t(`${count} 个成员`, `${count} ${count === 1 ? 'member' : 'members'}`);

  let state = null;
  let offline = false;
  let blocked = false;
  let saving = false;
  let checkingAll = false;
  let signature = '';
  let historySignature = '';
  let editingGroupId = null;
  let dialogOpener = null;
  let dialogManualExclude = new Set();
  let dialogOrder = [];

  function cleanName(name) {
    return String(name ?? '').replace(/^[\p{Regional_Indicator}\s]+/u, '').trim();
  }
  function memberName(member) {
    return cleanName(member.kind === 'group' ? groupName({ id: member.groupId, name: member.label }) : member.label);
  }
  function regionOf(name) {
    const match = String(name ?? '').match(/[\p{Regional_Indicator}]{2}/u);
    if (match) return [...match[0]].map(char => String.fromCharCode(char.codePointAt(0) - 0x1f1e6 + 65)).join('');
    const countries = [['香港','HK'],['日本','JP'],['台湾','TW'],['新加坡','SG'],['美国','US'],['韩国','KR'],['德国','DE'],['英国','UK'],['法国','FR']];
    return countries.find(([label]) => String(name).includes(label))?.[1] ?? '·';
  }
  function formatTime(isoOrMs) {
    if (!isoOrMs) return t('未巡检', 'Not checked yet');
    return new Date(isoOrMs).toLocaleTimeString(document.documentElement.lang, { hour12: false });
  }
  function compileClientMatcher(pattern) {
    const raw = String(pattern ?? '').trim();
    if (!raw) return null;
    if (raw.startsWith('/') && raw.endsWith('/') && raw.length > 2) {
      try { const re = new RegExp(raw.slice(1, -1), 'i'); return text => re.test(text); }
      catch { return () => false; }
    }
    try { const re = new RegExp(raw, 'i'); return text => re.test(text); }
    catch {
      const tokens = raw.split(/[|,，\s]+/).map(item => item.trim().toLowerCase()).filter(Boolean);
      return tokens.length ? text => tokens.some(token => text.toLowerCase().includes(token)) : null;
    }
  }

  function computeDialogPreview() {
    const pool = state?.pooledNodes ?? [];
    const policy = state?.policy;
    const subChecks = [...document.querySelectorAll('#group-sub-checks input:checked')].map(input => input.value);
    const subSet = subChecks.length ? new Set(subChecks) : null;
    const includeFn = compileClientMatcher($('group-include').value);
    const excludeFn = compileClientMatcher($('group-exclude').value);
    const nestedRefs = [...document.querySelectorAll('#group-nested-checks input:checked')].map(input => `group:${input.value}`);
    const excludeInfo = policy?.excludeInfoNodes !== false;

    const matched = [];
    for (const ref of nestedRefs) {
      const targetGroup = (policy?.groups ?? []).find(item => `group:${item.id}` === ref);
      if (targetGroup) matched.push({ key: ref, label: t('[节点组] ', '[Group] ') + groupName(targetGroup) });
    }
    for (const node of pool) {
      if (dialogManualExclude.has(node.key)) continue;
      if (excludeInfo && node.isInfo) continue;
      if (subSet && !subSet.has(node.subscriptionId)) continue;
      const haystack = `${node.rawTag} ${node.subscriptionName}`;
      if (includeFn && !includeFn(haystack)) continue;
      if (excludeFn && excludeFn(haystack)) continue;
      matched.push({ key: node.key, label: `${node.subscriptionName ? `[${subscriptionName(node.subscriptionName, node.subscriptionId)}] ` : ''}${cleanName(node.rawTag)}` });
    }

    // Apply custom order
    const byKey = new Map(matched.map(item => [item.key, item]));
    const ordered = [];
    const seen = new Set();
    for (const key of dialogOrder) {
      if (byKey.has(key) && !seen.has(key)) { seen.add(key); ordered.push(byKey.get(key)); }
    }
    for (const item of matched) {
      if (!seen.has(item.key)) { seen.add(item.key); ordered.push(item); }
    }

    $('group-preview-count').textContent = memberCount(ordered.length);
    const list = $('group-preview-list');
    if (!ordered.length) {
      list.replaceChildren(el('p', 'muted', t('当前条件下没有匹配到节点，请放宽筛选词或检查已启用订阅。', 'No matching nodes. Try broader filters or check your enabled subscriptions.')));
      return ordered;
    }
    const strategy = $('group-strategy').value;
    const displayLimit = 40;
    const rows = ordered.slice(0, displayLimit).map((item, idx) => {
      const row = el('div', 'group-preview-item');
      row.append(el('span', '', `${strategy === 'fallback' ? `#${idx + 1} ` : ''}${item.label}`));
      const controls = el('div', 'group-preview-controls');
      if (strategy === 'fallback' && idx > 0) {
        const up = el('button'); up.type = 'button'; up.title = t('上移优先', 'Move up'); up.append(icon('arrowUp'));
        up.addEventListener('click', () => {
          const keys = ordered.map(entry => entry.key);
          [keys[idx - 1], keys[idx]] = [keys[idx], keys[idx - 1]];
          dialogOrder = keys;
          computeDialogPreview();
        });
        controls.append(up);
      }
      if (!item.key.startsWith('group:')) {
        const removeBtn = el('button'); removeBtn.type = 'button'; removeBtn.title = t('从此组排除', 'Exclude from group'); removeBtn.append(icon('close'));
        removeBtn.addEventListener('click', () => {
          dialogManualExclude.add(item.key);
          computeDialogPreview();
        });
        controls.append(removeBtn);
      }
      row.append(controls);
      return row;
    });
    if (ordered.length > displayLimit) {
      rows.push(el('p', 'muted', t(`…其余 ${ordered.length - displayLimit} 个节点已省略显示`, `Showing the first ${displayLimit} members`)));
    }
    list.replaceChildren(...rows);
    window.renderIcons();
    return ordered;
  }

  function updateStrategyFields() {
    const strategy = $('group-strategy').value;
    $('sticky-help').hidden = strategy !== 'sticky';
    const isManual = strategy === 'selector' || strategy === 'sticky';
    $('group-probe-fields').hidden = isManual;
    $('group-bw-row').hidden = isManual;
  }

  function openGroupDialog(existing, trigger) {
    if (!state?.policy) return;
    editingGroupId = existing?.id ?? null;
    dialogOpener = trigger ?? document.activeElement;
    dialogManualExclude = new Set(existing?.manualExclude ?? []);
    dialogOrder = [...(existing?.order ?? [])];
    $('group-dialog-title').textContent = existing ? t('编辑节点组 · ', 'Edit group · ') + groupName(existing) : t('新建节点组', 'New group');
    $('group-name').value = existing?.name ?? '';
    $('group-strategy').value = existing?.strategy ?? 'urltest';
    $('group-include').value = existing?.include ?? '';
    $('group-exclude').value = existing?.exclude ?? '不推荐|0\\.1x';
    $('group-interval').value = String(existing?.intervalMinutes ?? 30);
    $('group-tolerance').value = String(existing?.toleranceMs ?? 50);
    $('group-timeout').value = String(existing?.timeoutMs ?? 5000);
    $('group-bw-enabled').checked = Boolean(existing?.bandwidthTest?.enabled);
    $('group-bw-interval').value = String(existing?.bandwidthTest?.intervalMinutes ?? 120);
    $('group-dialog-error').hidden = true;

    const enabledSet = new Set(state.enabledSubscriptionIds ?? []);
    const activeSubs = (state.subscriptions ?? []).filter(sub => enabledSet.has(sub.id));
    const pickedSubs = new Set(existing?.subscriptionIds ?? []);
    $('group-sub-checks').replaceChildren(...activeSubs.map(sub => {
      const label = el('label', 'check-chip');
      const box = el('input'); box.type = 'checkbox'; box.value = sub.id; box.checked = pickedSubs.has(sub.id);
      box.addEventListener('change', computeDialogPreview);
      label.append(box, el('span', '', subscriptionName(sub.name, sub.id)));
      return label;
    }));

    const otherGroups = (state.policy.groups ?? []).filter(item => item.id !== editingGroupId);
    const pickedNested = new Set((existing?.manualInclude ?? []).filter(item => item.startsWith('group:')).map(item => item.slice(6)));
    $('group-nested-field').hidden = otherGroups.length === 0;
    $('group-nested-checks').replaceChildren(...otherGroups.map(group => {
      const label = el('label', 'check-chip');
      const box = el('input'); box.type = 'checkbox'; box.value = group.id; box.checked = pickedNested.has(group.id);
      box.addEventListener('change', computeDialogPreview);
      label.append(box, el('span', '', groupName(group)));
      return label;
    }));

    updateStrategyFields();
    computeDialogPreview();
    $('group-dialog').showModal();
    $('group-name').focus();
  }

  async function savePolicyMutation(mutator, successMessage) {
    if (!state?.policy || saving || offline) return;
    saving = true;
    signature = '';
    render(state);
    try {
      const nextPolicy = structuredClone(state.policy);
      nextPolicy.enabled = true;
      mutator(nextPolicy);
      await options.api('/api/policy', { policy: nextPolicy });
      const refreshed = await options.api('/api/state');
      options.update(refreshed);
      if (successMessage) options.notice(successMessage);
    } catch (error) {
      options.error(error.message);
    } finally {
      saving = false;
      signature = '';
      if (state) render(state);
    }
  }

  async function triggerCheck(groupId) {
    if (offline || state?.phase !== 'running') return;
    if (!groupId) checkingAll = true;
    signature = '';
    render(state);
    try {
      await options.api('/api/groups/check', { groupId: groupId ?? null });
      options.update(await options.api('/api/state'));
      options.notice(groupId ? t('节点组巡检已完成', 'Group check complete') : t('全部节点组巡检已完成', 'All groups checked'));
    } catch (error) {
      options.error(error.message);
    } finally {
      checkingAll = false;
      signature = '';
      if (state) render(state);
    }
  }

  async function triggerSpeedtest(groupId) {
    if (offline || state?.phase !== 'running') return;
    try {
      await options.api('/api/groups/speedtest', { groupId });
      options.update(await options.api('/api/state'));
      options.notice(t('已开始真实下载测速（隔离通道，不影响当前上网）', 'Download test started on a separate connection.'));
    } catch (error) {
      options.error(error.message);
    }
  }

  function renderCard(group, locked) {
    const name = groupName(group);
    const running = state.phase === 'running';
    const bwRunning = Boolean(state.scheduler?.bandwidthJob?.running);
    const checking = Boolean(group.status?.checking);
    const card = el('article', `group-card${group.isDefault ? ' default-group' : ''}`);

    const head = el('header', 'group-card-head');
    const titleWrap = el('div', 'group-card-title');
    titleWrap.append(el('h3', '', name));
    const badges = el('div', 'group-badges');
    badges.append(el('span', `subscription-badge${group.isDefault ? ' selected' : ''}`, strategyLabel(group.strategy)));
    if (group.isDefault) badges.append(el('span', 'subscription-badge selected', t('默认出口', 'Default')));
    badges.append(el('span', 'muted', memberCount(group.memberCount)));
    titleWrap.append(badges);

    const actions = el('div', 'group-card-actions');
    const mkBtn = (iconName, label, fn, disabled = false, cls = '') => {
      const btn = el('button', `icon-button${cls ? ` ${cls}` : ''}`);
      btn.type = 'button';
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.disabled = locked || disabled;
      btn.append(icon(iconName));
      btn.addEventListener('click', fn);
      return btn;
    };
    const checkBtn = mkBtn('refresh', t(`立即巡检 ${name}`, `Check ${name} now`), () => triggerCheck(group.id), !running || checking);
    if (checking) checkBtn.classList.add('spinning');
    actions.append(
      checkBtn,
      mkBtn('gauge', t(`真实下载测速 ${name}`, `Test download speed for ${name}`), () => triggerSpeedtest(group.id), !running || bwRunning || group.memberCount === 0),
      mkBtn('edit', t('编辑 ', 'Edit ') + name, event => openGroupDialog(group, event.currentTarget)),
    );
    if (!group.isDefault) {
      actions.append(mkBtn('trash', t('删除 ', 'Delete ') + name, () => {
        void savePolicyMutation(policy => {
          policy.groups = policy.groups.filter(item => item.id !== group.id);
          for (const g of policy.groups) {
            g.manualInclude = (g.manualInclude ?? []).filter(entry => entry !== `group:${group.id}`);
          }
          for (const preset of policy.presets ?? []) {
            if (preset.target === group.id) preset.target = policy.defaultGroupId;
          }
          for (const rule of policy.rules ?? []) {
            if (rule.target === group.id) rule.target = policy.defaultGroupId;
          }
        }, t(`已删除节点组「${name}」`, `Deleted group “${name}”`));
      }, false, 'danger'));
    }
    head.append(titleWrap, actions);

    // Current active member box
    const currentMember = group.members.find(item => item.outboundTag === group.currentTag) ?? group.members[0] ?? null;
    const currentBox = el('div', 'group-current');
    currentBox.append(el('span', 'region-badge', currentMember ? regionOf(currentMember.label) : '—'));
    const copy = el('div', 'group-current-copy');
    const currentTitle = currentMember ? memberName(currentMember) : t('无可用节点', 'No nodes available');
    const subHint = currentMember?.kind === 'group'
      ? t('嵌套节点组', 'Nested group') + (group.currentLeaf ? ` → ${cleanName(group.currentLeaf)}` : '')
      : currentMember?.subscriptionName
        ? t('来源：', 'From ') + subscriptionName(currentMember.subscriptionName, currentMember.subscriptionId) + (currentMember.exhausted ? t('（额度已用完）', ' (quota used up)') : '')
        : '—';
    copy.append(el('strong', '', currentTitle), el('small', '', subHint));
    const metrics = el('div', 'group-current-metrics');
    if (currentMember) {
      const delaySpan = el('span', `delay${!currentMember.tested ? '' : currentMember.error ? ' failed' : currentMember.delay > 150 ? ' slow' : ''}`, currentMember.delay ? `${currentMember.delay} ms` : currentMember.tested ? t('不可达', 'Unreachable') : t('未测', 'Untested'));
      metrics.append(delaySpan);
      if (currentMember.bandwidth?.mbps) {
        metrics.append(el('span', 'bw', `${currentMember.bandwidth.mbps} MB/s`));
      }
    }
    currentBox.append(copy, metrics);

    // Quick manual override selector
    const picker = el('div', 'group-picker');
    const select = el('select');
    select.setAttribute('aria-label', t(`${name} 手动切换成员`, `Switch member of ${name}`));
    if (!group.members.length) {
      const emptyOpt = el('option', '', t('无匹配成员', 'No matching members'));
      emptyOpt.value = '';
      select.append(emptyOpt);
      select.disabled = true;
    } else {
      for (const member of group.members) {
        const delayPart = member.delay ? ` · ${member.delay}ms` : '';
        const bwPart = member.bandwidth?.mbps ? ` · ${member.bandwidth.mbps}MB/s` : '';
        const prefix = member.kind === 'group' ? t('[组] ', '[Group] ') : (member.subscriptionName ? `[${subscriptionName(member.subscriptionName, member.subscriptionId)}] ` : '');
        const opt = el('option', '', `${prefix}${memberName(member)}${delayPart}${bwPart}`);
        opt.value = member.outboundTag;
        select.append(opt);
      }
      select.value = group.currentTag ?? group.members[0].outboundTag;
      select.disabled = locked || ['starting', 'stopping'].includes(state.phase);
      select.addEventListener('change', async () => {
        try {
          await options.api('/api/groups/select', { groupId: group.id, member: select.value });
          options.update(await options.api('/api/state'));
          options.notice(t(`「${name}」已切换至 ${cleanName(select.value)}`, `“${name}” switched to ${cleanName(select.value)}`));
        } catch (error) {
          options.error(error.message);
        }
      });
    }
    picker.append(select);

    const meta = el('div', 'group-card-meta');
    const scheduleText = group.strategy === 'sticky'
      ? (group.status?.protectedUntil > Date.now() ? t('切换保护中 · 30 秒巡检', 'Cooldown · Checks every 30 s') : t('30 秒巡检 · 同地区优先', 'Checks every 30 s · Same region first'))
      : group.strategy === 'selector'
      ? t('手动固定模式', 'Manual selection')
      : t(`每 ${group.intervalMinutes} 分钟巡检`, `Checks every ${group.intervalMinutes} min`) + (group.strategy === 'urltest' ? t(' · 容差 ', ' · Tolerance ') + `${group.toleranceMs} ms` : '');
    const lastText = checking ? t('正在巡检…', 'Checking…') : t('上次：', group.status?.lastCheckAt ? 'Last check ' : '') + formatTime(group.status?.lastCheckAt);
    meta.append(el('span', '', scheduleText), el('span', '', lastText));

    card.append(head, currentBox, picker, meta);
    if (group.status?.lastError) {
      card.append(el('p', 'group-card-warn', window.managerI18n.error(group.status.lastError)));
    }
    return card;
  }

  function renderHistory(history) {
    const box = $('switch-history-box');
    const sig = JSON.stringify([document.documentElement.lang, history]);
    if (sig === historySignature) return;
    historySignature = sig;
    if (!history?.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    $('switch-history-count').textContent = t(`${history.length} 条`, String(history.length));
    $('switch-history-list').replaceChildren(...history.map(item => {
      const row = el('div', 'switch-history-row');
      const body = el('div');
      const name = groupName({ id: item.groupId, name: item.groupName });
      const from = item.from === '无' ? t('无', 'None') : cleanName(item.from);
      body.append(
        el('strong', '', `${name}${t('：', ': ')}${from} → ${cleanName(item.to)}${item.toDelay ? ` (${item.toDelay} ms)` : ''}`),
        el('small', '', window.managerI18n.error(item.reason)),
      );
      row.append(el('time', '', formatTime(item.time)), body);
      return row;
    }));
  }

  function render(next, flags = {}) {
    if (!next) return;
    state = next;
    offline = Boolean(flags.offline ?? offline);
    blocked = Boolean(flags.busy ?? blocked) || saving;
    const preview = Boolean(flags.preview);
    const enabled = Boolean(next.policy?.enabled) && !preview;
    const section = $('custom-groups-section');
    section.hidden = !enabled;
    if (!enabled) return;

    const locked = offline || blocked;
    const groups = next.customGroups ?? [];
    const bwJob = next.scheduler?.bandwidthJob;
    const bwBanner = $('bandwidth-banner');
    bwBanner.hidden = !bwJob?.running;
    if (bwJob?.running) {
      bwBanner.textContent = t(`正在执行真实下载测速（${bwJob.done}/${bwJob.total}）`, `Testing download speed (${bwJob.done}/${bwJob.total})`)
        + (bwJob.currentTag ? t(' · 当前：', ' · ') + cleanName(bwJob.currentTag) : '');
    }

    const subs = next.enabledSubscriptionIds?.length ?? 0;
    $('custom-groups-summary').textContent = t(
      `${groups.length} 个节点组 · 已启用 ${subs} 个订阅 · 按各组策略巡检`,
      `${groups.length} ${groups.length === 1 ? 'group' : 'groups'} · ${subs} ${subs === 1 ? 'subscription' : 'subscriptions'} enabled · Checks vary by group`,
    );
    $('check-all-groups').disabled = locked || checkingAll || next.phase !== 'running';
    $('check-all-groups').classList.toggle('spinning', checkingAll);
    $('create-group').disabled = locked;

    renderHistory(next.scheduler?.switchHistory ?? []);

    const nextSig = JSON.stringify([document.documentElement.lang, groups, locked, next.phase, bwJob?.running, checkingAll]);
    if (nextSig !== signature && !$('custom-group-grid').contains(document.activeElement)) {
      signature = nextSig;
      $('custom-group-grid').replaceChildren(...groups.map(group => renderCard(group, locked)));
      window.renderIcons();
    }
  }

  $('check-all-groups').addEventListener('click', () => triggerCheck(null));
  $('create-group').addEventListener('click', event => openGroupDialog(null, event.currentTarget));
  $('close-group-dialog').addEventListener('click', () => $('group-dialog').close());
  $('cancel-group-dialog').addEventListener('click', () => $('group-dialog').close());
  $('group-dialog').addEventListener('close', () => dialogOpener?.focus?.());
  $('group-strategy').addEventListener('change', () => { updateStrategyFields(); computeDialogPreview(); });
  $('group-include').addEventListener('input', computeDialogPreview);
  $('group-exclude').addEventListener('input', computeDialogPreview);

  $('group-form').addEventListener('submit', async event => {
    event.preventDefault();
    const errEl = $('group-dialog-error');
    const name = $('group-name').value.trim();
    if (!name) {
      errEl.textContent = t('请输入节点组名称。', 'Enter a group name.');
      errEl.hidden = false;
      return;
    }
    const strategy = $('group-strategy').value;
    const subscriptionIds = [...document.querySelectorAll('#group-sub-checks input:checked')].map(input => input.value);
    const nestedRefs = [...document.querySelectorAll('#group-nested-checks input:checked')].map(input => `group:${input.value}`);
    const include = $('group-include').value.trim();
    const exclude = $('group-exclude').value.trim();
    const intervalMinutes = Number($('group-interval').value) || 30;
    const toleranceMs = Number($('group-tolerance').value);
    const timeoutMs = Number($('group-timeout').value) || 5000;
    const bwEnabled = $('group-bw-enabled').checked;
    const bwInterval = Number($('group-bw-interval').value) || 120;

    const id = editingGroupId || `group-${Date.now().toString(36).slice(-6)}`;
    const displayName = groupName({ id, name });
    errEl.hidden = true;
    $('group-dialog').close();

    await savePolicyMutation(policy => {
      const existing = policy.groups.find(item => item.id === id);
      const nextGroup = {
        id,
        name,
        strategy,
        subscriptionIds,
        include,
        exclude,
        manualInclude: nestedRefs,
        manualExclude: [...dialogManualExclude],
        order: [...dialogOrder],
        intervalMinutes,
        toleranceMs: Number.isFinite(toleranceMs) ? toleranceMs : 50,
        timeoutMs,
        testUrl: existing?.testUrl ?? 'https://www.gstatic.com/generate_204',
        bandwidthTest: {
          enabled: bwEnabled,
          intervalMinutes: bwInterval,
          bytes: existing?.bandwidthTest?.bytes ?? 1572864,
        },
        selected: existing?.selected ?? null,
      };
      if (existing) Object.assign(existing, nextGroup);
      else policy.groups.push(nextGroup);
    }, editingGroupId
      ? t(`节点组「${displayName}」已保存并应用`, `Group “${displayName}” saved and applied`)
      : t(`已新建节点组「${displayName}」`, `Created group “${displayName}”`));
  });

  return { render };
};
