const day = 86_400_000;

export function parseID(value) {
  if (!/^\d+$/.test(value ?? '')) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function dateRange(url) {
  const end = url.searchParams.get('end');
  const start = url.searchParams.get('start');
  for (const value of [start, end]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '') || !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 10) !== value) return null;
  }
  const span = Date.parse(end) - Date.parse(start);
  return span >= 0 && span < 30 * day ? { start, end } : null;
}
