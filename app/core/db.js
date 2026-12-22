import { assertSurface, TABLES } from './surfaces.js';
import { canWrite, PermissionError } from './auth.js';
import { emit } from './bus.js';
import { createMemoryDriver } from './drivers/memory.js';
import { openLocalDriver } from './drivers/local-idb.js';
import { openSupabaseDriver } from './drivers/supabase.js';

let driver = null;
let auditSink = null;
let writeHook = null;
const counters = { conflicts: 0 };

export async function connect(config = {}) {
  if (config.backend === 'supabase') {
    driver = await openSupabaseDriver(config);
  } else if (typeof indexedDB !== 'undefined') {
    try {
      driver = await openLocalDriver(TABLES);
    } catch (err) {
      console.warn('IndexedDB unavailable - data will not survive a reload', err);
      driver = createMemoryDriver();
    }
  } else {
    driver = createMemoryDriver();
  }
  return driver.kind;
}

export function useDriver(d) { driver = d; }
export function setAuditSink(fn) { auditSink = fn; }
export function setWriteHook(fn) { writeHook = fn; }
function told(op, table, id, previous = null, row = null) {
  try { writeHook?.({ op, table, id, previous, row }); } catch (err) { console.warn('write hook failed', err); }
}
export function driverKind() { return driver?.kind ?? null; }
export function conflictCount() { return counters.conflicts; }

function needDriver() {
  if (!driver) throw new Error('db: not connected');
  return driver;
}

function writeGate(table) {
  const surface = assertSurface(table);
  needDriver();
  if (!auditSink) throw new Error('db: audit sink not installed - write refused');
  if (!canWrite(table)) throw new PermissionError(`write ${table}`);
  return surface;
}

export const db = {
  async get(table, id) {
    assertSurface(table);
    return (await needDriver().get(table, id)) ?? null;
  },

  async list(table, where) {
    assertSurface(table);
    const rows = await needDriver().list(table);
    return where ? rows.filter(where) : rows;
  },

  async put(table, row, { expected, reason, batch } = {}) {
    if (writeGate(table).appendOnly) throw new Error(`${table} is append-only`);
    if (!row?.id) throw new Error('db.put: row.id is required (use newId())');
    const res = await driver.put(table, row, expected);
    if (!res.ok) {
      counters.conflicts += 1;
      emit('conflict', { table, id: row.id, reason: res.reason });
      return res;
    }
    await auditSink({
      action: res.previous ? 'update' : 'insert',
      table, recordId: res.row.id, before: res.previous, after: res.row, reason, batch,
    });
    told('put', table, res.row.id, res.previous, res.row);
    emit('changed', { table, id: res.row.id });
    return res;
  },

  async remove(table, id, { intent, expected, reason, batch } = {}) {
    if (writeGate(table).appendOnly) throw new Error(`${table} is append-only`);
    if (!intent) throw new Error('db.remove: deletes are intent-based - pass { intent }');
    const res = await driver.remove(table, id, expected);
    if (!res.ok) {
      if (res.conflict) {
        counters.conflicts += 1;
        emit('conflict', { table, id, reason: res.reason });
      }
      return res;
    }
    await auditSink({
      action: 'delete', table, recordId: id, before: res.previous, after: null,
      reason: reason || intent, batch,
    });
    told('delete', table, id);
    emit('changed', { table, id });
    return res;
  },

  async append(table, entry) {
    const surface = assertSurface(table);
    if (!surface.appendOnly) throw new Error(`${table} is not append-only - use put`);
    if (!canWrite(table)) throw new PermissionError(`write ${table}`);
    const res = await needDriver().append(table, entry);
    told('append', table, entry.id);
    return res;
  },

  async adopt(table, row, { current = null } = {}) {
    assertSurface(table);
    return needDriver().adopt(table, row, current);
  },
  async forget(table, id, { current = null } = {}) {
    assertSurface(table);
    return needDriver().drop(table, id, current);
  },
  async adoptLog(entry) {
    assertSurface('activity');
    return needDriver().append('activity', entry);
  },

  async eraseLocal() {
    if (!needDriver().wipe) throw new Error('This store can\'t be erased.');
    return needDriver().wipe([...TABLES]);
  },

  async dumpAll() {
    const out = {};
    for (const table of TABLES) out[table] = await needDriver().list(table);
    return out;
  },
  async restoreDump(table, row) {
    const surface = assertSurface(table);
    if (surface.appendOnly) return needDriver().append(table, row);
    const here = await needDriver().get(table, row.id);
    const time = (r) => Date.parse(r?.updated_at ?? '') || 0;
    if (here && time(here) >= time(row)) return { ok: true, kept: true };
    return needDriver().adopt(table, row, here?.updated_at ?? null);
  },
  async restoreBlob(id, blob) {
    if (await needDriver().getBlob(id)) return;
    return needDriver().putBlob(id, blob);
  },

  async putBlob(id, blob) {
    if (!canWrite('audio_files')) throw new PermissionError('store audio');
    return needDriver().putBlob(id, blob);
  },

  async getBlob(id) {
    return needDriver().getBlob(id);
  },

  async listBlobs() {
    return needDriver().listBlobs?.() ?? [];
  },

  async dropBlob(id, { intent } = {}) {
    if (!intent) throw new Error('db.dropBlob: pass { intent }');
    if (!canWrite('audio_files')) throw new PermissionError('delete audio');
    return needDriver().removeBlob(id);
  },

  async estimate() {
    return needDriver().estimate?.() ?? null;
  },
};
