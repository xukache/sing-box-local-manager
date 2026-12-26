import { setTimeout as wait } from 'node:timers/promises';

const AI_URL = 'https://chatgpt.com/robots.txt';
const MINUTE = 60_000;
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return (sorted[mid] + sorted[sorted.length - 1 - mid]) / 2;
};

export function quality(samples, speed) {
  const ratio = field => samples.filter(row => row[field]).length / samples.length;
  const delays = samples.filter(row => row.net).map(row => row.net);
  const delay = delays.length ? median(delays) : Infinity;
  const jitter = delays.length > 1 ? median(delays.map(ms => Math.abs(ms - delay))) : 100;
  const score = 35 * ratio('net') + 30 * ratio('ai') + 20 / (1 + delay / 300)
    + 10 / (1 + jitter / 100) + 5 * (speed == null ? 0.5 : Math.min(1, speed / 5));
  return { score, delay };
}

async function parallel(list, active, run) {
  let index = 0;
  async function worker() {
    while (active() && index < list.length) await run(list[index++]);
  }
  await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker));
}

// One instance per group and scheduler generation. All probes use an explicit
// outbound. Never move the live selector just to test a candidate.
export class StickyHealth {
  history = new Map();
  blocked = new Map();
  nextSweep = 0;
  protectedUntil = 0;

  async check({ group, members, current, region, probe, active, switchTo, speed,
    status, log, now = Date.now, pause = wait, warn = false }) {
    const groupId = group.id;
    const stay = reason => ({ groupId, switched: false, reason });
    const alarm = reason => {
      status.lastError = reason;
      log(reason);
      return stay(reason);
    };
    if (!current) return alarm('无法确认当前出口，保留原选择');
    const candidates = members.filter(m => m.kind === 'node' && !m.exhausted && m.key !== current.key
      && !(this.blocked.get(m.key) > now()));
    const sample = async member => {
      const [net, ai] = await Promise.all([probe(member, group.testUrl), probe(member, AI_URL)]);
      const row = { net, ai, time: now() };
      const recent = (this.history.get(member.key) ?? []).filter(x => now() - x.time < 60 * MINUTE);
      this.history.set(member.key, [...recent.slice(-9), row]);
      return row;
    };
    const healthy = row => Boolean(row.net && row.ai);
    const attempts = now() < this.protectedUntil ? 4 : 3;
    const cause = current.exhausted ? '当前订阅已耗尽' : `当前出口连续 ${attempts} 次探测失败`;
    if (!current.exhausted) {
      let recovered = false;
      // Require one additional failure during the protection window.
      for (let i = 0; i < attempts; i++) {
        if (i) await pause(2000);
        if (!active()) return stay('cancelled');
        const result = await sample(current);
        // A generic probe outage alone must not evict a working AI connection.
        if (result.ai) {
          if (warn && !i && active()) await sample(current);
          recovered = true;
          break;
        }
      }
      if (recovered) {
        if (now() >= this.nextSweep && active()) {
          this.nextSweep = now() + 10 * MINUTE;
          await parallel(candidates, active, m => sample(m));
        }
        return stay('healthy');
      }
    }
    if (!active()) return stay('cancelled');
    // A fresh round of generic failures across the pool also covers loss of
    // local connectivity. Do not commit anything without two successful pairs.
    const home = region(current);
    const same = candidates.filter(m => home && region(m) === home);
    const other = candidates.filter(m => !home || region(m) !== home);
    const qualify = async list => {
      const valid = [];
      await parallel(list, active, async m => {
        if (!healthy(await sample(m)) || !active()) return;
        if (!healthy(await sample(m))) return;
        valid.push({ member: m, ...quality(this.history.get(m.key), speed(m)) });
      });
      return valid.sort((a, b) => b.score - a.score || a.delay - b.delay);
    };
    const local = await qualify(same);
    const attempt = async (list, label) => {
      for (const { member, delay } of list) {
        if (!active()) break;
        const result = await switchTo(member, delay, cause + '，' + label);
        if (result === 'cancelled') return stay('cancelled');
        if (result === 'recovered') return stay('recovered');
        if (!result) {
          this.blocked.set(member.key, now() + 15 * MINUTE);
          continue;
        }
        this.blocked.set(current.key, now() + 15 * MINUTE);
        this.protectedUntil = now() + 10 * MINUTE;
        status.protectedUntil = this.protectedUntil;
        return { groupId, switched: true, from: current.outboundTag, to: member.outboundTag };
      }
    };
    const localResult = await attempt(local.filter(x => x.delay <= 300), '同地区优先');
    if (localResult) return localResult;
    const remote = await qualify(other);
    const remoteResult = await attempt(remote.filter(x => x.delay <= 300), '跨地区择优');
    if (remoteResult) return remoteResult;
    const slower = [...local, ...remote].filter(x => x.delay > 300).sort((a, b) => b.score - a.score);
    return await attempt(slower, '高延迟节点保底') ?? (active()
      ? alarm('没有通过双重验证的备用出口，保留原节点，请检查本机网络和 AI 服务')
      : stay('cancelled'));
  }
}

export { AI_URL };
