export function parseUsage(header) {
  if (!header) return { status: 'unavailable' };
  const values = new Map();
  for (const field of String(header).split(';')) {
    const match = /^\s*(upload|download|total)\s*=\s*(\d+)\s*$/i.exec(field);
    if (!match) {
      if (/^\s*(upload|download|total)\s*=/i.test(field)) return { status: 'invalid' };
      continue;
    }
    const key = match[1].toLowerCase(); const value = Number(match[2]);
    if (!Number.isSafeInteger(value) || values.has(key)) return { status: 'invalid' };
    values.set(key, value);
  }
  if (!['upload', 'download', 'total'].every(key => values.has(key))) return { status: 'unavailable' };
  const upload = values.get('upload'), download = values.get('download'), total = values.get('total');
  const used = upload + download;
  if (!Number.isSafeInteger(used)) return { status: 'invalid' };
  if (total === 0) return { status: 'unlimited', upload, download, used, total: null, remaining: null };
  return { status: 'known', upload, download, used, total, remaining: Math.max(total - used, 0), ratio: Math.min(used / total, 1), exhausted: used >= total };
}
