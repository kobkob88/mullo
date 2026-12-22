export function massDeleteAlerts(entries, { windowMs = 10 * 60_000, threshold = 25, now = Date.now() } = {}) {
  const counts = new Map();
  for (const e of entries) {
    if (e.action !== 'delete' || now - Date.parse(e.at) > windowMs) continue;
    counts.set(e.table, (counts.get(e.table) ?? 0) + 1);
  }
  return [...counts]
    .filter(([, rows]) => rows >= threshold)
    .map(([table, rows]) => ({
      table, rows,
      message: `${rows} ${table} rows deleted in the last ${Math.round(windowMs / 60_000)} min`,
    }));
}

export function pendingLevel(oldestAtIso, now = Date.now()) {
  if (!oldestAtIso) return 'none';
  const age = now - Date.parse(oldestAtIso);
  if (age > 30 * 60_000) return 'alert';
  if (age > 5 * 60_000) return 'warn';
  return 'ok';
}
