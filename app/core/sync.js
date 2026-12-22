import { disk } from './disk.js';

const OUTBOX = 'echo:outbox';
const RECEIPTS = 'echo:receipts';
const cursorKey = (table) => `echo:cursor:${table}`;
const heldKey = (table) => `echo:held:${table}`;
export const RECEIPT_CHECK_MS = 90_000;

export function outbox() { return disk.get(OUTBOX, []); }
export function enqueue(op) {
  const entry = { ...op, queuedAt: op.queuedAt ?? new Date().toISOString() };
  disk.set(OUTBOX, [...outbox(), entry]);
  return entry;
}
export function dequeue(ids) {
  const done = new Set(ids);
  disk.set(OUTBOX, outbox().filter((e) => !done.has(e.id)));
}

export function cursor(table) { return disk.get(cursorKey(table), null); }
export function advanceCursor(table, next, { applied }) {
  if (!applied) return cursor(table);
  disk.set(cursorKey(table), next);
  return next;
}

export function heldSet(table) { return new Set(disk.get(heldKey(table), [])); }
export function saveHeldSet(table, ids) { disk.set(heldKey(table), [...ids]); }

export function recordReceipt(table, id, stamp, now = Date.now()) {
  disk.set(RECEIPTS, [...disk.get(RECEIPTS, []), { table, id, stamp, sentAt: now }]);
}
export function dueReceipts(now = Date.now()) {
  return disk.get(RECEIPTS, []).filter((r) => now - r.sentAt >= RECEIPT_CHECK_MS);
}
export function clearReceipts(keys) {
  const done = new Set(keys.map((k) => `${k.table}:${k.id}`));
  disk.set(RECEIPTS, disk.get(RECEIPTS, []).filter((r) => !done.has(`${r.table}:${r.id}`)));
}

export function mergeDelta({ base, local, changed = [], deleted = [], dirty = new Set() }) {
  const next = { ...local };
  const nextBase = { ...base };
  const conflicts = [];

  for (const remote of changed) {
    const id = remote.id;
    const b = base[id];
    const l = local[id];
    nextBase[id] = remote;
    if (!l || !dirty.has(id)) { next[id] = remote; continue; }
    const merged = { ...remote };
    for (const key of new Set([...Object.keys(l), ...Object.keys(remote)])) {
      if (key === 'updated_at') continue;
      const localChanged = !b || !same(l[key], b[key]);
      if (!localChanged) continue;
      merged[key] = l[key];
      if (b && !same(remote[key], b[key]) && !same(remote[key], l[key])) {
        conflicts.push({ id, key, local: l[key], remote: remote[key] });
      }
    }
    next[id] = merged;
  }

  for (const id of deleted) {
    delete nextBase[id];
    if (dirty.has(id)) {
      conflicts.push({ id, key: '*', local: local[id], remote: null });
      continue;
    }
    delete next[id];
  }

  return { next, base: nextBase, conflicts };
}

const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
function same(a, b) {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}
