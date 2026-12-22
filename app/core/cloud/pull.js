import { disk } from '../disk.js';
import { cursor, advanceCursor } from '../sync.js';
import { fromServerRow } from '../server-rows.js';
import { db } from '../db.js';
import { emit } from '../bus.js';
import { BASE, PULLED, cursorName } from './keys.js';
import { ORDER, onServer } from './link.js';
import { call } from './transport.js';
import { adoptRow, applyDeletes, dropReplacedTasks } from './conflicts.js';

const PAGE = 200;
const OVERLAP_MS = 5 * 60_000;
const SETTLED_MS = 10 * 60_000;
export const settledCursor = (from, now = Date.now()) => Boolean(from) && now - Date.parse(from) >= OVERLAP_MS + SETTLED_MS;
export const PULL_EVERY_MS = 60_000;
const stampOf = (table) => (table === 'activity' ? 'received_at' : 'updated_at');

const since = (stamp) => new Date(Date.parse(stamp) - OVERLAP_MS).toISOString();
export const idCursorName = (name) => `${name}:id`;
const quoted = (v) => `"${String(v).replace(/"/g, '')}"`;
export const afterRow = (stamp, at, id) => `(${stamp}.gt.${quoted(at)},and(${stamp}.eq.${quoted(at)},id.gt.${quoted(id)}))`;

async function pullTable(table, arrived) {
  const stamp = stampOf(table);
  const name = cursorName(table);
  const from = cursor(name);
  const seen = new Set();
  const settled = settledCursor(from);
  let after = from ? (settled ? from : since(from)) : null;
  let afterId = settled ? cursor(idCursorName(name)) : null;
  let newer = settled;
  let held = false;
  let count = 0;
  for (;;) {
    const q = new URLSearchParams({ select: '*', order: `${stamp}.asc,id.asc`, limit: String(PAGE) });
    if (after && afterId) q.set('or', afterRow(stamp, after, afterId));
    else if (after) q.set(stamp, `${newer ? 'gt' : 'gte'}.${after}`);
    const page = await (await call(`rest/v1/${table}?${q}`, { method: 'GET' })).json();
    const fresh = page.filter((r) => !seen.has(r.id));
    for (const r of fresh) seen.add(r.id);
    const rows = fresh.map((r) => fromServerRow(table, r));
    let ok = true;
    let landed = 0;
    if (table === 'activity') {
      for (const e of rows) {
        if (!(await db.get('activity', e.id))) landed += 1;
        await db.adoptLog(e);
      }
      ({ ok, dropped: landed } = await applyDeletes(rows, arrived, landed));
    } else {
      const base = disk.get(BASE, {});
      for (const r of rows) {
        const res = await adoptRow(table, r, base);
        if (!res) ok = false;
        else if (res !== 'same') landed += 1;
        if (res && res !== 'same' && table === 'recordings' && r.tasks_run) await dropReplacedTasks(r.id);
      }
      const ids = arrived.get(table) ?? new Set();
      for (const r of rows) ids.add(r.id);
      arrived.set(table, ids);
    }
    if (!ok) held = true;
    const last = page[page.length - 1];
    if (last && !held) {
      advanceCursor(name, last[stamp], { applied: true });
      advanceCursor(idCursorName(name), last.id, { applied: true });
    }
    count += fresh.length;
    if (landed) emit('changed', { table, pulled: landed });
    if (page.length < PAGE) break;
    after = last[stamp];
    afterId = last.id;
  }
  return count;
}

let pulledAt = 0;
let pulling = false;

export const lastPullAt = () => pulledAt;
export const isPulling = () => pulling;

export async function pullAll(step, notify) {
  pulling = true;
  notify();
  try {
    const arrived = new Map();
    let count = 0;
    for (const table of ORDER) if (onServer(table, step)) count += await pullTable(table, arrived);
    pulledAt = Date.now();
    disk.set(PULLED, new Date().toISOString());
    return count;
  } finally {
    pulling = false;
  }
}
