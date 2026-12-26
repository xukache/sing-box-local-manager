import { StickyHealth, AI_URL } from './sticky.mjs';
import { randomUUID } from 'node:crypto';
import { ProxyAgent, request as undiciRequest } from 'undici';
import { DEFAULT_BANDWIDTH_BYTES, DEFAULT_BANDWIDTH_URL, DEFAULT_TEST_URL } from './policy.mjs';
import { groupOutboundTag, SPEEDTEST_GROUP_TAG } from './composer.mjs';

const HISTORY_LIMIT = 50;
export const SAME_REGION_MAX_DELAY_MS = 300;

const REGION_PATTERNS = [
  ['HK', /香港|hong\s*kong|(?:^|[^a-z])hk(?:$|[^a-z])/i],
  ['TW', /台湾|台灣|taiwan|台北|高雄|台中|(?:^|[^a-z])tw(?:$|[^a-z])/i],
  ['SG', /新加坡|狮城|singapore|(?:^|[^a-z])sg(?:$|[^a-z])/i],
  ['JP', /日本|东京|大阪|japan|tokyo|osaka|(?:^|[^a-z])jp(?:$|[^a-z])/i],
  ['US', /美国|美國|洛杉矶|圣何塞|硅谷|西雅图|united\s*states|\bu\.?s\.?a?\b/i],
  ['KR', /韩国|韓國|首尔|korea|seoul|(?:^|[^a-z])kr(?:$|[^a-z])/i],
  ['ID', /印度尼西亚|印尼|indonesia|(?:^|[^a-z])id(?:$|[^a-z])/i],
  ['IN', /印度|india|(?:^|[^a-z])in(?:$|[^a-z])/i],
  ['GB', /英国|英國|伦敦|united\s*kingdom|britain|\bu\.?k\.?\b|(?:^|[^a-z])gb(?:$|[^a-z])/i],
  ['DE', /德国|德國|法兰克福|germany|frankfurt|(?:^|[^a-z])de(?:$|[^a-z])/i],
  ['FR', /法国|法國|巴黎|france|paris|(?:^|[^a-z])fr(?:$|[^a-z])/i],
  ['NL', /荷兰|荷蘭|阿姆斯特丹|netherlands|(?:^|[^a-z])nl(?:$|[^a-z])/i],
  ['CA', /加拿大|canada|(?:^|[^a-z])ca(?:$|[^a-z])/i],
  ['AU', /澳大利亚|澳洲|悉尼|australia|(?:^|[^a-z])au(?:$|[^a-z])/i],
  ['MY', /马来西亚|馬來西亞|马来|malaysia|(?:^|[^a-z])my(?:$|[^a-z])/i],
  ['VN', /越南|vietnam|(?:^|[^a-z])vn(?:$|[^a-z])/i],
  ['PH', /菲律宾|菲律賓|philippines|(?:^|[^a-z])ph(?:$|[^a-z])/i],
  ['TH', /泰国|泰國|曼谷|thailand|(?:^|[^a-z])th(?:$|[^a-z])/i],
  ['TR', /土耳其|turkey|türkiye|(?:^|[^a-z])tr(?:$|[^a-z])/i],
  ['RU', /俄罗斯|俄羅斯|莫斯科|russia|(?:^|[^a-z])ru(?:$|[^a-z])/i],
  ['ES', /西班牙|spain|(?:^|[^a-z])es(?:$|[^a-z])/i],
  ['IT', /意大利|italy|(?:^|[^a-z])it(?:$|[^a-z])/i],
  ['MX', /墨西哥|mexico|(?:^|[^a-z])mx(?:$|[^a-z])/i],
  ['BR', /巴西|brazil|(?:^|[^a-z])br(?:$|[^a-z])/i],
  ['AR', /阿根廷|argentina|(?:^|[^a-z])ar(?:$|[^a-z])/i],
  ['AE', /迪拜|阿联酋|dubai|uae|(?:^|[^a-z])ae(?:$|[^a-z])/i],
  ['NG', /尼日利亚|nigeria|(?:^|[^a-z])ng(?:$|[^a-z])/i],
];

export function regionOfNode(name) {
  const text = String(name ?? '');
  if (!text) return null;
  const flag = text.match(/[\p{Regional_Indicator}]{2}/u);
  if (flag) {
    return [...flag[0]].map(char => String.fromCharCode(char.codePointAt(0) - 0x1f1e6 + 65)).join('');
  }
  for (const [code, pattern] of REGION_PATTERNS) {
    if (pattern.test(text)) return code;
  }
  return null;
}

function regionOfMember(member) {
  if (!member || member.kind === 'group') return null;
  return regionOfNode(member.label ?? member.rawTag ?? member.outboundTag);
}

export async function measureDownloadSpeed(proxyPort, options = {}) {
  const bytes = options.bytes ?? DEFAULT_BANDWIDTH_BYTES;
  const timeoutMs = options.timeoutMs ?? 12000;
  const baseUrl = options.url ?? DEFAULT_BANDWIDTH_URL;
  const targetUrl = baseUrl.includes('?') ? baseUrl : `${baseUrl}?bytes=${bytes}`;
  const agent = new ProxyAgent(`http://127.0.0.1:${proxyPort}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('测速超时')), timeoutMs);
  timer.unref?.();
  try {
    const response = await undiciRequest(targetUrl, {
      dispatcher: agent,
      signal: controller.signal,
      headersTimeout: Math.min(timeoutMs, 8000),
      bodyTimeout: timeoutMs,
      headers: { 'User-Agent': 'sing-box-manager/1.0' },
    });
    if (response.statusCode < 200 || response.statusCode >= 300) {
      response.body.resume();
      throw new Error(`测速端点返回 HTTP ${response.statusCode}`);
    }
    const started = performance.now();
    let downloaded = 0;
    for await (const chunk of response.body) {
      downloaded += chunk.length;
      if (downloaded >= bytes) {
        controller.abort();
        break;
      }
    }
    const elapsedMs = Math.max(1, performance.now() - started);
    if (downloaded < 16384) throw new Error('下载数据不足，无法计算速率');
    const mbps = Number(((downloaded / (1024 * 1024)) / (elapsedMs / 1000)).toFixed(2));
    return { mbps, bytes: downloaded, elapsedMs: Math.round(elapsedMs) };
  } catch (error) {
    if (error?.name === 'AbortError' && controller.signal.aborted && !controller.signal.reason?.message?.includes('超时')) {
      throw new Error('测速已中止');
    }
    throw new Error(error?.message?.includes('超时') ? '下载测速超时' : `下载测速失败：${error?.message ?? '网络错误'}`);
  } finally {
    clearTimeout(timer);
    await agent.close().catch(() => {});
  }
}

export class GroupScheduler {
  constructor(hooks) {
    this.hooks = hooks; // { getState, getPolicy, getResolvedGroups, getPool, clash, getSpeedtestPort, onLog, onNotify, onGroupSelected, measureDownload }
    this.timers = new Map();
    this.bwTimers = new Map();
    this.groupStatus = new Map();
    this.bandwidth = new Map(); // outboundTag -> { mbps, testedAt, error }
    this.bandwidthJob = { running: false, groupId: null, total: 0, done: 0, currentTag: null };
    this.switchHistory = [];
    this.sticky = new Map();
    this.generation = 0;
    this.running = false;
  }

  start() {
    this.stop();
    const policy = this.hooks.getPolicy();
    if (!policy?.enabled) return;
    this.sticky.clear();
    this.running = true;
    const gen = ++this.generation;
    const now = Date.now();

    for (const group of policy.groups) {
      const intervalMs = group.strategy === 'sticky' ? 30_000 : Math.max(60_000, (group.intervalMinutes ?? 30) * 60_000);
      const prev = this.groupStatus.get(group.id) ?? {};
      this.groupStatus.set(group.id, {
        groupId: group.id,
        checking: false,
        lastCheckAt: prev.lastCheckAt ?? null,
        nextCheckAt: group.strategy === 'selector' ? null : now + 2500,
        lastError: null,
        lastSwitchAt: prev.lastSwitchAt ?? null,
      });

      if (group.strategy !== 'selector') {
        const initialTimer = setTimeout(() => {
          if (!this.running || this.generation !== gen) return;
          void this.checkGroup(group.id, { trigger: 'startup' }).finally(() => {
            if (!this.running || this.generation !== gen) return;
            this.scheduleNext(group.id, intervalMs, gen);
          });
        }, 2500);
        initialTimer.unref?.();
        this.timers.set(group.id, initialTimer);
      }

      if (group.bandwidthTest?.enabled && !['selector', 'sticky'].includes(group.strategy)) {
        const bwMs = Math.max(15 * 60_000, (group.bandwidthTest.intervalMinutes ?? 120) * 60_000);
        const bwTimer = setInterval(() => {
          if (!this.running || this.generation !== gen) return;
          void this.runBandwidthTest({ groupId: group.id, trigger: 'scheduled' }).catch(() => {});
        }, bwMs);
        bwTimer.unref?.();
        this.bwTimers.set(group.id, bwTimer);
      }
    }
  }

  scheduleNext(groupId, intervalMs, gen) {
    const existing = this.timers.get(groupId);
    if (existing) clearTimeout(existing);
    if (!this.running || this.generation !== gen) return;
    const status = this.groupStatus.get(groupId);
    if (status) status.nextCheckAt = Date.now() + intervalMs;
    const timer = setTimeout(() => {
      if (!this.running || this.generation !== gen) return;
      void this.checkGroup(groupId, { trigger: 'scheduled' }).finally(() => {
        if (!this.running || this.generation !== gen) return;
        this.scheduleNext(groupId, intervalMs, gen);
      });
    }, intervalMs);
    timer.unref?.();
    this.timers.set(groupId, timer);
  }

  stop() {
    this.running = false;
    this.generation++;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const timer of this.bwTimers.values()) clearInterval(timer);
    this.bwTimers.clear();
    for (const status of this.groupStatus.values()) {
      status.checking = false;
      status.nextCheckAt = null;
    }
    this.bandwidthJob.running = false;
  }

  async probeMember(member, testUrl, timeoutMs, gen) {
    try {
      const encoded = encodeURIComponent(member.outboundTag);
      const url = `/proxies/${encoded}/delay?url=${encodeURIComponent(testUrl || DEFAULT_TEST_URL)}&timeout=${timeoutMs}`;
      const result = await this.hooks.clash(url);
      if (!Number.isFinite(result.delay) || result.delay <= 0) {
        return { ok: false, delay: null, error: '超时或不可达' };
      }
      if (this.generation === gen && member.kind === 'node') {
        this.hooks.onNodeDelay?.(member.outboundTag, result.delay, null);
      }
      return { ok: true, delay: result.delay, error: null };
    } catch {
      if (this.generation === gen && member.kind === 'node') {
        this.hooks.onNodeDelay?.(member.outboundTag, null, '超时或不可达');
      }
      return { ok: false, delay: null, error: '超时或不可达' };
    }
  }

  async checkAll(options = {}) {
    const policy = this.hooks.getPolicy();
    if (!policy?.enabled) return [];
    const results = [];
    for (const group of policy.groups) {
      results.push(await this.checkGroup(group.id, options));
    }
    return results;
  }

  async checkGroup(groupId, options = {}) {
    const policy = this.hooks.getPolicy();
    if (!policy?.enabled) return null;
    const group = policy.groups.find(item => item.id === groupId);
    if (!group) throw new Error('节点组不存在。');
    const resolved = this.hooks.getResolvedGroups()?.get(group.id) ?? [];
    const status = this.groupStatus.get(group.id) ?? { groupId: group.id, checking: false, lastCheckAt: null, nextCheckAt: null, lastError: null, lastSwitchAt: null };
    this.groupStatus.set(group.id, status);
    if (status.checking) return { skipped: true, groupId };

    const gen = this.generation;
    status.checking = true;
    status.lastError = null;
    const groupTag = groupOutboundTag(group.id, policy.defaultGroupId);
    try {
      if (!resolved.length) {
        status.lastCheckAt = Date.now();
        status.lastError = '该节点组当前无匹配节点';
        return { groupId, switched: false, reason: 'empty' };
      }

      const currentInfo = await this.hooks.clash(`/proxies/${encodeURIComponent(groupTag)}`).catch(() => ({}));
      const currentTag = currentInfo.now ?? null;

      if (group.strategy === 'sticky') {
        const state = this.sticky.get(groupId) ?? new StickyHealth();
        this.sticky.set(groupId, state);
        const active = () => this.running && this.generation === gen;
        const current = resolved.find(m => m.outboundTag === currentTag);
        const route = '/proxies/' + encodeURIComponent(groupTag);
        const probe = async (member, url) => {
          if (!active()) return null;
          const result = await this.probeMember(member, url, 3000, gen);
          return result.ok ? result.delay : null;
        };
        const switchTo = async (member, delay, reason) => {
          if (!active()) return 'cancelled';
          if (!current.exhausted && await probe(current, AI_URL)) return 'recovered';
          const commit = async () => {
            if (!active() || (await this.hooks.clash(route)).now !== currentTag) return 'cancelled';
            if (!active()) return 'cancelled';
            try {
              await this.hooks.clash(route, 'PUT', { name: member.outboundTag });
              if ((await this.hooks.clash(route)).now !== member.outboundTag) throw new Error('出口读回失败');
              if (!await probe({ outboundTag: groupTag }, AI_URL)) {
                await this.hooks.clash(route, 'PUT', { name: currentTag });
                return false;
              }
              if (!active()) return 'cancelled';
              await this.hooks.persistSticky?.(group, member.key);
            } catch (error) {
              if (active()) await this.hooks.clash(route, 'PUT', { name: currentTag });
              throw error;
            }
            await this.recordSwitch(group, currentTag, member, delay, reason);
            return true;
          };
          return this.hooks.exclusive ? this.hooks.exclusive(commit) : commit();
        };
        const result = await state.check({
          group, members: resolved, current, region: regionOfMember, probe, active, switchTo, status,
          speed: m => this.bandwidth.get(m.outboundTag)?.mbps,
          warn: this.hooks.recentAiErrors?.(),
          log: text => this.hooks.onLog?.('WARN', group.name + ' · ' + text),
        });
        status.lastCheckAt = Date.now();
        return result;
      }

      // Determine candidate priority (deprioritize exhausted subscriptions if configured)
      const skipExhausted = Boolean(policy.skipExhaustedSubscriptions);
      const primaryCandidates = skipExhausted ? resolved.filter(member => !member.exhausted) : resolved;
      const exhaustedCandidates = skipExhausted ? resolved.filter(member => member.exhausted) : [];

      const results = new Map();
      const probeList = async list => {
        let cursor = 0;
        const worker = async () => {
          while (cursor < list.length && this.running && this.generation === gen) {
            const member = list[cursor++];
            const probe = await this.probeMember(member, group.testUrl, group.timeoutMs ?? 5000, gen);
            results.set(member.outboundTag, probe);
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker));
      };

      if (group.strategy === 'fallback') {
        // Ordered probe: stop at first healthy primary candidate, fallback to exhausted only if all primary failed
        let winner = null;
        let usedExhaustedFallback = false;
        for (const member of primaryCandidates) {
          if (!this.running || this.generation !== gen) return null;
          const probe = await this.probeMember(member, group.testUrl, group.timeoutMs ?? 5000, gen);
          results.set(member.outboundTag, probe);
          if (probe.ok) { winner = member; break; }
        }
        if (!winner && exhaustedCandidates.length) {
          for (const member of exhaustedCandidates) {
            if (!this.running || this.generation !== gen) return null;
            const probe = await this.probeMember(member, group.testUrl, group.timeoutMs ?? 5000, gen);
            results.set(member.outboundTag, probe);
            if (probe.ok) { winner = member; usedExhaustedFallback = true; break; }
          }
        }
        status.lastCheckAt = Date.now();
        if (!winner) {
          status.lastError = '组内所有候选节点均超时或不可达';
          this.hooks.onLog?.('WARN', `节点组「${group.name}」巡检完成，但所有候选节点均不可达。`);
          return { groupId, switched: false, reason: 'all_failed' };
        }
        const currentMember = resolved.find(item => item.outboundTag === currentTag);
        const currentWasExhausted = Boolean(skipExhausted && currentMember?.exhausted && !usedExhaustedFallback);
        if (winner.outboundTag !== currentTag) {
          const fromDelay = currentTag ? results.get(currentTag)?.delay ?? null : null;
          const toDelay = results.get(winner.outboundTag)?.delay ?? null;
          const reason = currentWasExhausted
            ? '原订阅额度已耗尽，故障转移至可用订阅'
            : fromDelay === null && currentTag
              ? '原节点不可达，故障转移至下一优先级节点'
              : '按故障转移优先级切换至更高优先可用节点';
          await this.applySwitch(group, groupTag, currentTag, winner, fromDelay, toDelay, reason, gen);
          return { groupId, switched: true, from: currentTag, to: winner.outboundTag, delay: toDelay, reason };
        }
        return { groupId, switched: false, current: currentTag, delay: results.get(currentTag)?.delay ?? null };
      }

      if (group.strategy === 'urltest') {
        await probeList(primaryCandidates);
        let reachable = primaryCandidates
          .map(member => ({ member, probe: results.get(member.outboundTag) }))
          .filter(item => item.probe?.ok)
          .sort((a, b) => a.probe.delay - b.probe.delay);
        let usedExhaustedFallback = false;

        if (!reachable.length && exhaustedCandidates.length) {
          await probeList(exhaustedCandidates);
          reachable = exhaustedCandidates
            .map(member => ({ member, probe: results.get(member.outboundTag) }))
            .filter(item => item.probe?.ok)
            .sort((a, b) => a.probe.delay - b.probe.delay);
          usedExhaustedFallback = true;
        }

        status.lastCheckAt = Date.now();
        if (!reachable.length) {
          status.lastError = '组内所有候选节点均超时或不可达';
          this.hooks.onLog?.('WARN', `节点组「${group.name}」巡检完成，但所有候选节点均不可达。`);
          return { groupId, switched: false, reason: 'all_failed' };
        }

        const best = reachable[0];
        const currentMember = resolved.find(item => item.outboundTag === currentTag);
        const currentProbe = currentTag ? results.get(currentTag) : null;
        const currentValid = Boolean(currentMember && currentProbe?.ok && (!skipExhausted || !currentMember.exhausted || usedExhaustedFallback));
        const tolerance = group.toleranceMs ?? 50;
        const maxSameRegionDelay = SAME_REGION_MAX_DELAY_MS;
        const currentRegion = regionOfMember(currentMember);
        const sameRegionReachable = currentRegion
          ? reachable.filter(item => regionOfMember(item.member) === currentRegion)
          : [];
        const bestSameRegion = sameRegionReachable.find(item => item.probe.delay <= maxSameRegionDelay) ?? null;

        let target = null;
        let reason = '';
        if (!currentTag || !currentMember) {
          target = best;
          reason = '初始化选择延迟最低节点';
        } else if (skipExhausted && currentMember.exhausted && !usedExhaustedFallback) {
          if (bestSameRegion) {
            target = bestSameRegion;
            reason = `原订阅额度已耗尽，优先切至同地区(${currentRegion})可用订阅（${bestSameRegion.probe.delay}ms）`;
          } else {
            target = best;
            reason = currentRegion
              ? `原订阅额度已耗尽且同地区(${currentRegion})无 ≤${maxSameRegionDelay}ms 可用节点，切至其他地区`
              : '原订阅额度已耗尽，自动切至其他可用订阅';
          }
        } else if (!currentValid) {
          if (bestSameRegion) {
            target = bestSameRegion;
            reason = `当前节点不可达，优先切至同地区(${currentRegion})可用节点（${bestSameRegion.probe.delay}ms）`;
          } else {
            target = best;
            reason = currentRegion
              ? (sameRegionReachable.length
                ? `当前节点不可达且同地区(${currentRegion})延迟均高于 ${maxSameRegionDelay}ms，切至其他地区最快节点（${best.probe.delay}ms）`
                : `当前节点不可达且同地区(${currentRegion})无可用节点，切至其他地区最快节点（${best.probe.delay}ms）`)
              : '当前节点不可达，自动切换至最快可用节点';
          }
        } else if (currentRegion) {
          if (currentProbe.delay <= maxSameRegionDelay) {
            // Keep staying in the current region while healthy and <= 300ms
            if (bestSameRegion && bestSameRegion.member.outboundTag !== currentTag && (currentProbe.delay - bestSameRegion.probe.delay) >= tolerance) {
              target = bestSameRegion;
              reason = `发现同地区(${currentRegion})更低延迟节点（${currentProbe.delay}ms → ${bestSameRegion.probe.delay}ms）`;
            }
          } else if (bestSameRegion) {
            target = bestSameRegion;
            reason = `当前节点延迟过高（${currentProbe.delay}ms > ${maxSameRegionDelay}ms），优先切至同地区(${currentRegion})节点（${bestSameRegion.probe.delay}ms）`;
          } else if (best.member.outboundTag !== currentTag && (best.probe.delay <= maxSameRegionDelay || (currentProbe.delay - best.probe.delay) >= tolerance)) {
            target = best;
            reason = `当前节点及同地区(${currentRegion})延迟均高于 ${maxSameRegionDelay}ms，切至其他地区最快节点（${currentProbe.delay}ms → ${best.probe.delay}ms）`;
          }
        } else if (best.member.outboundTag !== currentTag && (currentProbe.delay - best.probe.delay) >= tolerance) {
          target = best;
          reason = `发现更低延迟节点（${currentProbe.delay}ms → ${best.probe.delay}ms）`;
        }

        if (target && target.member.outboundTag !== currentTag) {
          await this.applySwitch(group, groupTag, currentTag, target.member, currentProbe?.delay ?? null, target.probe.delay, reason, gen);
          return { groupId, switched: true, from: currentTag, to: target.member.outboundTag, delay: target.probe.delay, reason };
        }
        return { groupId, switched: false, current: currentTag, delay: currentProbe?.delay ?? best.probe.delay };
      }

      // selector mode: only refresh latency metrics without switching
      await probeList(resolved);
      status.lastCheckAt = Date.now();
      return { groupId, switched: false, current: currentTag };
    } catch (error) {
      status.lastError = error.message;
      this.hooks.onLog?.('WARN', `节点组「${group.name}」巡检失败：${error.message}`);
      return { groupId, switched: false, error: error.message };
    } finally {
      status.checking = false;
    }
  }

  async applySwitch(group, groupTag, fromTag, toMember, fromDelay, toDelay, reason, gen) {
    if (!this.running || this.generation !== gen) return;
    await this.hooks.clash(`/proxies/${encodeURIComponent(groupTag)}`, 'PUT', { name: toMember.outboundTag });
    await this.recordSwitch(group, fromTag, toMember, toDelay, reason, fromDelay);
  }

  async recordSwitch(group, fromTag, toMember, toDelay, reason, fromDelay = null) {
    const status = this.groupStatus.get(group.id);
    if (status) status.lastSwitchAt = Date.now();

    const event = {
      id: randomUUID(),
      time: new Date().toISOString(),
      groupId: group.id,
      groupName: group.name,
      from: fromTag ?? '无',
      to: toMember.outboundTag,
      fromDelay,
      toDelay,
      reason,
    };
    this.switchHistory.unshift(event);
    if (this.switchHistory.length > HISTORY_LIMIT) this.switchHistory.length = HISTORY_LIMIT;

    const delayText = toDelay ? `（${toDelay} ms）` : '';
    this.hooks.onLog?.('INFO', `节点组「${group.name}」已切换：${event.from} → ${event.to}${delayText} · ${reason}`);
    await this.hooks.onGroupSelected?.(group.id, toMember.key);

    // Avoid notification spam on initial startup selection if fromTag was empty
    if (fromTag && fromTag !== toMember.outboundTag) {
      const policy = this.hooks.getPolicy();
      if (policy?.notifications?.desktop !== false) {
        const title = `sing-box · ${group.name} 已切换`;
        const body = `${event.from} → ${event.to}${delayText}\n${reason}`;
        void this.hooks.onNotify?.(title, body);
      }
    }
  }

  async runBandwidthTest({ groupId = null, nodeTag = null, trigger = 'manual' } = {}) {
    if (this.bandwidthJob.running) throw new Error('已有真实下载测速正在进行，请稍候。');
    const speedtestPort = this.hooks.getSpeedtestPort?.();
    if (!speedtestPort) throw new Error('代理未运行或测速通道未就绪。');
    const policy = this.hooks.getPolicy();
    const pool = this.hooks.getPool();
    if (!policy?.enabled || !pool) throw new Error('当前未启用自定义节点组策略。');

    let targets = [];
    let bytes = DEFAULT_BANDWIDTH_BYTES;
    if (nodeTag) {
      const entry = pool.byTag.get(nodeTag);
      if (!entry) throw new Error('未知节点。');
      targets = [entry.outboundTag];
    } else if (groupId) {
      const group = policy.groups.find(item => item.id === groupId);
      if (!group) throw new Error('节点组不存在。');
      bytes = group.bandwidthTest?.bytes ?? DEFAULT_BANDWIDTH_BYTES;
      const members = (this.hooks.getResolvedGroups()?.get(group.id) ?? []).filter(member => member.kind === 'node');
      // For scheduled test or large groups, limit to top 5 lowest-latency reachable nodes to save quota
      const measured = this.hooks.getMeasurements?.() ?? new Map();
      const sorted = [...members].sort((a, b) => (measured.get(a.outboundTag)?.delay ?? Infinity) - (measured.get(b.outboundTag)?.delay ?? Infinity));
      const limit = trigger === 'scheduled' ? 5 : 8;
      targets = sorted.slice(0, limit).map(member => member.outboundTag);
    } else {
      throw new Error('请指定要测速的节点或节点组。');
    }

    if (!targets.length) throw new Error('没有可测速的节点。');
    const gen = this.generation;
    this.bandwidthJob = { running: true, groupId, total: targets.length, done: 0, currentTag: null };
    const tester = this.hooks.measureDownload ?? measureDownloadSpeed;
    const results = [];
    try {
      for (const tag of targets) {
        if (!this.running || this.generation !== gen) break;
        this.bandwidthJob.currentTag = tag;
        try {
          await this.hooks.clash(`/proxies/${encodeURIComponent(SPEEDTEST_GROUP_TAG)}`, 'PUT', { name: tag });
          const res = await tester(speedtestPort, { bytes, timeoutMs: 12000 });
          this.bandwidth.set(tag, { mbps: res.mbps, bytes: res.bytes, elapsedMs: res.elapsedMs, testedAt: Date.now(), error: null });
          results.push({ tag, ...res, error: null });
          this.hooks.onLog?.('INFO', `下载测速 ${tag}：${res.mbps} MB/s（${res.elapsedMs} ms）`);
        } catch (error) {
          this.bandwidth.set(tag, { mbps: null, testedAt: Date.now(), error: error.message });
          results.push({ tag, mbps: null, error: error.message });
          this.hooks.onLog?.('WARN', `下载测速失败 ${tag}：${error.message}`);
        }
        this.bandwidthJob.done++;
      }

      // If group is urltest and current active node measured terrible (< 0.1 MB/s or failed) while another measured fast, switch!
      if (groupId && this.running && this.generation === gen) {
        const group = policy.groups.find(item => item.id === groupId);
        if (group && group.strategy === 'urltest') {
          const groupTag = groupOutboundTag(group.id, policy.defaultGroupId);
          const currentInfo = await this.hooks.clash(`/proxies/${encodeURIComponent(groupTag)}`).catch(() => ({}));
          const currentTag = currentInfo.now;
          const okResults = results.filter(item => Number.isFinite(item.mbps) && item.mbps > 0).sort((a, b) => b.mbps - a.mbps);
          const currentResult = results.find(item => item.tag === currentTag);
          if (okResults.length && (!currentResult || !currentResult.mbps || currentResult.mbps < 0.2)) {
            const members = this.hooks.getResolvedGroups()?.get(group.id) ?? [];
            const currentMember = members.find(item => item.outboundTag === currentTag);
            const currentRegion = regionOfMember(currentMember);
            const sameRegionFast = currentRegion
              ? okResults.find(item => {
                if (item.tag === currentTag || item.mbps < 0.2) return false;
                return regionOfMember(members.find(m => m.outboundTag === item.tag)) === currentRegion;
              })
              : null;
            const best = sameRegionFast ?? okResults[0];
            if (best.tag !== currentTag) {
              const member = members.find(item => item.outboundTag === best.tag);
              if (member) {
                const regionNote = sameRegionFast ? `同地区(${currentRegion})优先 · ` : '';
                const reason = `真实下载测速切换（${regionNote}${best.mbps} MB/s，原节点${currentResult?.error ? '失败' : `${currentResult?.mbps ?? 0} MB/s`}）`;
                await this.applySwitch(group, groupTag, currentTag, member, null, null, reason, gen);
              }
            }
          }
        }
      }
      return results;
    } finally {
      this.bandwidthJob = { running: false, groupId: null, total: 0, done: 0, currentTag: null };
    }
  }

  snapshot() {
    return {
      groupStatus: Object.fromEntries([...this.groupStatus.entries()].map(([id, value]) => [id, { ...value }])),
      bandwidth: Object.fromEntries([...this.bandwidth.entries()].map(([tag, value]) => [tag, { ...value }])),
      bandwidthJob: { ...this.bandwidthJob },
      switchHistory: this.switchHistory.slice(0, 30),
    };
  }
}
