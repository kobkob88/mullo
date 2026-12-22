import { db } from '../db.js';
import { disk } from '../disk.js';
import { emit } from '../bus.js';
import { mergeDelta } from '../sync.js';
import { COLUMNS, toServerRow } from '../server-rows.js';
import { BASE, CLASHES } from './keys.js';
import { queue } from './queue.js';

export const canonical = (v) => (Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);
export const sameContent = (table, a, b) =>
  JSON.stringify(canonical(toServerRow(table, a))) === JSON.stringify(canonical(toServerRow(table, b)));
export const sameJson = (a, b) => JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));

const later = (a, b) => Date.parse(a) > Date.parse(b);

function noteClashes(found) {
  if (!found.length) return;
  const at = new Date().toISOString();
  disk.set(CLASHES, [...disk.get(CLASHES, []), ...found.map((c) => ({ ...c, at }))].slice(-50));
}

export const clashes = () => disk.get(CLASHES, []);

const replacedBy = (task, rec) => Boolean(rec?.tasks_run) && task?.origin === 'extracted' && task.status === 'open'
  && !task.edited && (task.run ?? null) !== rec.tasks_run;

export async function dropReplacedTasks(recordingId) {
  const rec = await db.get('recordings', recordingId);
  if (!rec?.tasks_run) return 0;
  let dropped = 0;
  for (const task of await db.list('action_items', (a) => a.recording_id === recordingId)) {
    if (!replacedBy(task, rec) || queue()[`action_items:${task.id}`]) continue;
    if ((await db.forget('action_items', task.id, { current: task.updated_at ?? null })).ok) dropped += 1;
  }
  if (dropped) emit('changed', { table: 'action_items', pulled: dropped });
  return dropped;
}

export async function adoptRow(table, remote, base) {
  const key = `${table}:${remote.id}`;
  const local = await db.get(table, remote.id);
  if (local && (local.updated_at === remote.updated_at || sameContent(table, local, remote))) return 'same';
  if (!local && queue()[key]?.op === 'delete') return 'same';
  const current = local?.updated_at ?? null;
  const dirty = queue()[key]?.op === 'put';
  if (table === 'action_items' && !dirty && replacedBy(remote, await db.get('recordings', remote.recording_id))) {
    if (!local) return 'same';
    return (await db.forget(table, remote.id, { current })).ok;
  }
  if (!local || !dirty) return (await db.adopt(table, remote, { current })).ok;
  const b = base[key];
  const { next, conflicts } = mergeDelta({
    base: b ? { [remote.id]: b } : {}, local: { [remote.id]: local }, changed: [remote], dirty: new Set([remote.id]),
  });
  const res = await db.adopt(table, { ...next[remote.id], updated_at: local.updated_at }, { current });
  if (!res.ok) return false;
  disk.set(BASE, { ...disk.get(BASE, {}), [key]: remote });
  noteClashes(conflicts.map((c) => ({ table, id: c.id, field: c.key })));
  return true;
}

export async function applyDeletes(entries, arrived, landed = 0) {
  let ok = true;
  let dropped = landed;
  const clashes = [];
  for (const e of entries) {
    if (e.action !== 'delete' || e.table === 'activity' || !COLUMNS[e.table]) continue;
    if (arrived.get(e.table)?.has(e.record_id)) continue;
    const local = await db.get(e.table, e.record_id);
    if (!local) continue;
    if (local.updated_at && later(local.updated_at, e.at)) continue;
    if (queue()[`${e.table}:${e.record_id}`]?.op === 'put') {
      clashes.push({ table: e.table, id: e.record_id, field: '*' });
      continue;
    }
    if (!(await db.forget(e.table, e.record_id, { current: local.updated_at ?? null })).ok) ok = false;
    else dropped += 1;
  }
  noteClashes(clashes);
  return { ok, dropped };
}
