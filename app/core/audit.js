import { db, setAuditSink } from './db.js';
import { disk } from './disk.js';
import { newId } from './ids.js';
import { nextStamp } from './clock.js';
import { getSession } from './auth.js';
import { emit } from './bus.js';

const QUEUE_KEY = 'echo:audit-queue';
let flushing = null;

export function installAudit() {
  setAuditSink(logWrite);
}

async function logWrite({ action, table, recordId, before, after, reason, batch }) {
  const entry = {
    id: newId(),
    at: new Date().toISOString(),
    seq: nextStamp(),
    actor: getSession()?.userId ?? 'unknown',
    action, table,
    record_id: recordId,
    before: before ?? null,
    after: after ?? null,
    reason: reason ?? null,
    batch: batch ?? null,
  };
  disk.set(QUEUE_KEY, [...disk.get(QUEUE_KEY, []), entry]);
  await flushAudit();
}

export function pendingAudit() {
  return disk.get(QUEUE_KEY, []);
}

export function flushAudit() {
  if (!flushing) {
    flushing = (async () => {
      const delivered = new Set();
      for (const entry of disk.get(QUEUE_KEY, [])) {
        try {
          await db.append('activity', entry);
          delivered.add(entry.id);
        } catch (err) {
          console.warn('activity entry kept for retry', entry.id, err);
        }
      }
      disk.set(QUEUE_KEY, disk.get(QUEUE_KEY, []).filter((e) => !delivered.has(e.id)));
      emit('pending', null);
    })().finally(() => { flushing = null; });
  }
  return flushing;
}

export async function listActivity() {
  const rows = await db.list('activity');
  const key = (e) => e.seq ?? e.at;
  return rows.sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));
}

export async function deletedNote(id) {
  if (!id) return null;
  const rows = await listActivity();
  return rows.find((e) => e.action === 'delete' && e.table === 'recordings' && e.before
    && (e.record_id === id || e.before.id === id || e.before.external_id === id)) ?? null;
}

export async function restoreDeleted(entryId) {
  const all = await db.list('activity');
  const entry = all.find((e) => e.id === entryId);
  if (!entry || entry.action !== 'delete' || !entry.before) throw new Error('Nothing to restore');
  const group = entry.batch ? all.filter((e) => e.batch === entry.batch && e.action === 'delete') : [entry];
  const batch = newId();
  for (const e of group) {
    await db.put(e.table, e.before, { reason: `restored (activity ${e.id})`, batch });
  }
  for (const e of entry.batch && entry.table === 'folders' ? all.filter((x) => x.batch === entry.batch && x.action === 'update' && x.before) : []) {
    const added = Object.keys(e.after ?? {}).filter((k) => !(k in e.before));
    await db.put(e.table, { ...e.before, ...Object.fromEntries(added.map((k) => [k, null])) }, {
      expected: e.after?.updated_at, reason: `restored (activity ${e.id})`, batch,
    });
  }
  return group.length;
}

export async function revertEdit(entryId) {
  const all = await db.list('activity');
  const entry = all.find((e) => e.id === entryId);
  if (!entry || entry.action !== 'update' || !entry.before) throw new Error('Nothing to revert');
  const batch = entry.batch ? all.filter((e) => e.batch === entry.batch) : [];
  const together = (e) => e.before && (e.action === 'update' || (e.action === 'delete' && e.table !== 'recordings'));
  const group = batch.length > 1 && batch.every(together) ? batch : [entry];
  let failed = 0;
  const back = newId();
  for (const e of group) {
    if (e.action === 'delete') {
      await db.put(e.table, e.before, { reason: `restored (activity ${e.id})`, batch: back });
      continue;
    }
    const added = Object.keys(e.after ?? {}).filter((k) => !(k in e.before));
    const res = await db.put(e.table, { ...e.before, ...Object.fromEntries(added.map((k) => [k, null])) }, {
      expected: e.after?.updated_at,
      reason: `reverted (activity ${e.id})`,
    });
    if (!res.ok) failed += 1;
  }
  if (failed === group.length) throw new Error('It was changed again since - open it and fix it by hand.');
  if (entry.batch) emit('reverted', entry.batch);
  if (failed) throw new Error(`Undone, but ${failed} of ${group.length} changed again since and kept that change.`);
  return group.length;
}
