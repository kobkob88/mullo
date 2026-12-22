import { db } from '../db.js';
import { disk } from '../disk.js';
import { emit } from '../bus.js';
import { account } from '../account.js';
import { newId, idFrom } from '../ids.js';
import { QUEUE, STUCK, BASE, JOINED } from './keys.js';
import { ORDER, linkState } from './link.js';
import { enqueue, enqueueAudio, retryStuck, passAgain } from './queue.js';
import { Refused, call, accountRows } from './transport.js';
import { adoptRow } from './conflicts.js';

function swapIds(value, ids) {
  if (typeof value === 'string') return ids.get(value) ?? value;
  if (Array.isArray(value)) { const out = value.map((v) => swapIds(v, ids)); return out.some((v, i) => v !== value[i]) ? out : value; }
  if (value && typeof value === 'object') {
    let changed = false;
    const out = {};
    for (const [k, v] of Object.entries(value)) { out[k] = swapIds(v, ids); if (out[k] !== v) changed = true; }
    return changed ? out : value;
  }
  return value;
}

export async function joinAccountCopies() {
  const stuck = disk.get(STUCK, {});
  let joined = 0;
  for (const key of Object.keys(stuck).filter((k) => stuck[k].duplicate)) {
    const local = await db.get('recordings', key.slice('recordings:'.length));
    if (local) {
      if (local.transcribe_job || local.summary_job || local.ai_state === 'working') continue;
      const [remote] = await accountRows('recordings', { source: `eq.${local.source}`, external_id: `eq.${local.external_id}` });
      if (remote?.id === local.id) continue;
      if (!remote) {
        if ((await deletedElsewhere(local)) !== true) continue;
        if (!(await forgetNoteHere(local))) continue;
      } else {
        if (!(await takeAccountCopy(local, remote))) continue;
        joined += 1;
      }
    }
    const left = disk.get(STUCK, {});
    delete left[key];
    disk.set(STUCK, left);
  }
  if (!joined) return;
  disk.set(JOINED, disk.get(JOINED, 0) + joined);
  emit('changed', { table: null });
}

async function deletedElsewhere(row) {
  if (row?.source !== 'watch' || !row.external_id) return false;
  const serverId = await idFrom(`watch-note:${account().user()?.id}:${row.external_id}`);
  return deletedInAccount('watch', row.external_id, { ids: serverId !== row.id ? [serverId] : [], except: row.id });
}
export async function goneFromAccount(row, key) {
  if (row.source !== 'watch' || !row.external_id || disk.get(BASE, {})[key]) return false;
  try {
    const [remote] = await accountRows('recordings', { source: 'eq.watch', external_id: `eq.${row.external_id}` });
    if (remote) return false;
  } catch (err) {
    if (err instanceof Refused) return false;
    throw err;
  }
  return (await deletedElsewhere(row)) === true && forgetNoteHere(row);
}

async function forgetNoteHere(local) {
  const rows = [];
  for (const t of ['transcripts', 'action_items', 'audio_files']) for (const r of await db.list(t)) if (r.recording_id === local.id) rows.push([t, r]);
  rows.push(['recordings', local]);
  for (const [t, r] of rows) if (!(await db.forget(t, r.id, { current: r.updated_at ?? null })).ok) return false;
  const keys = rows.map(([t, r]) => `${t}:${r.id}`);
  for (const store of [QUEUE, STUCK, BASE]) {
    const held = disk.get(store, {});
    for (const k of keys) delete held[k];
    disk.set(store, held);
  }
  emit('changed', { table: 'recordings', pulled: 1 });
  return true;
}

const askKey = (q) => String(q ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
function answeredOnto(theirs, mine) {
  const list = [...(theirs ?? [])];
  let changed = false;
  for (const a of (mine ?? []).filter((x) => x?.state === 'answered')) {
    const at = list.findIndex((x) => askKey(x.q) === askKey(a.q));
    if (at < 0) list.push(a);
    else if (list[at].state !== 'answered') list[at] = a;
    else continue;
    changed = true;
  }
  return changed ? list : null;
}

async function takeAccountCopy(local, remote) {
  const theirs = {};
  for (const t of ['audio_files', 'transcripts', 'action_items']) theirs[t] = await accountRows(t, { recording_id: `eq.${remote.id}` });
  const base = disk.get(BASE, {});
  for (const t of ['audio_files', 'transcripts', 'action_items']) {
    for (const r of theirs[t]) if (!(await adoptRow(t, r, base))) return false;
  }
  const ids = new Map([[local.id, remote.id]]);
  const drop = [];
  const kids = async (t) => (await db.list(t)).filter((r) => r.recording_id === local.id);

  const main = theirs.audio_files.find((f) => f.id === remote.audio_file_id && f.storage !== 'removed');
  let audioId = main ? main.id : null;
  for (const f of await kids('audio_files')) {
    if (main && f.id === local.audio_file_id) {
      const blob = await db.getBlob(f.id);
      if (blob && !(await db.getBlob(main.id))) {
        await db.putBlob(main.id, blob);
        enqueueAudio([main.id]);
      }
      if (blob) await db.dropBlob(f.id, { intent: 'moved to the account\'s copy of the same note' });
      ids.set(f.id, main.id);
      drop.push(['audio_files', f]);
    } else if (f.id === local.audio_file_id) audioId = f.id;
  }
  if (theirs.transcripts.length) for (const r of await kids('transcripts')) drop.push(['transcripts', r]);
  if (theirs.action_items.length) {
    for (const r of await kids('action_items')) if (r.origin === 'extracted') drop.push(['action_items', r]);
  }

  for (const [t, r] of [...drop, ['recordings', local]]) {
    if (!(await db.forget(t, r.id, { current: r.updated_at ?? null })).ok) return false;
  }
  const gone = new Set([...drop.map(([t, r]) => `${t}:${r.id}`), `recordings:${local.id}`]);
  const left = disk.get(STUCK, {});
  for (const k of gone) delete left[k];
  disk.set(STUCK, left);
  const b = disk.get(BASE, {});
  for (const k of gone) delete b[k];
  disk.set(BASE, b);

  const queued = [];
  const here = await db.get('recordings', remote.id);
  const accountWorking = Boolean(remote.summary_job || remote.transcribe_job);
  if (local.status === 'ready' && remote.status !== 'ready' && !accountWorking) {
    const row = { ...remote, ...swapIds(local, ids), id: remote.id, audio_file_id: audioId };
    if (!(await db.adopt('recordings', row, { current: here?.updated_at ?? null })).ok) return false;
    queued.push(['recordings', remote.id, 'put']);
  } else {
    if (!(await adoptRow('recordings', remote, disk.get(BASE, {})))) return false;
    const now = await db.get('recordings', remote.id);
    const answers = answeredOnto(now.answers, local.answers);
    if ((audioId && now.audio_file_id !== audioId) || answers) {
      const row = { ...now, ...(audioId ? { audio_file_id: audioId } : {}), ...(answers ? { answers } : {}) };
      if (!(await db.adopt('recordings', row, { current: now.updated_at ?? null })).ok) return false;
      queued.push(['recordings', remote.id, 'put']);
    }
  }
  for (const table of ORDER) {
    if (table === 'activity') continue;
    for (const row of await db.list(table)) {
      const next = swapIds(row, ids);
      if (next === row) continue;
      if (!(await db.adopt(table, next, { current: row.updated_at ?? null })).ok) return false;
      queued.push([table, row.id, 'put']);
    }
  }
  if (queued.length) { enqueue(queued); passAgain(); }
  return true;
}

export async function accountNote(source, externalId) {
  if (linkState() !== 'mine' || typeof externalId !== 'string' || !externalId) return null;
  try {
    const [remote] = await accountRows('recordings', { source: `eq.${source}`, external_id: `eq.${externalId}` });
    if (!remote) return null;
    const transcripts = await accountRows('transcripts', { recording_id: `eq.${remote.id}` });
    if (!transcripts.length) return null;
    const kids = [
      ['audio_files', await accountRows('audio_files', { recording_id: `eq.${remote.id}` })],
      ['transcripts', transcripts],
      ['action_items', await accountRows('action_items', { recording_id: `eq.${remote.id}` })],
    ];
    const base = disk.get(BASE, {});
    if (!(await adoptRow('recordings', remote, base))) return null;
    for (const [table, rows] of kids) for (const r of rows) await adoptRow(table, r, base);
    emit('changed', { table: 'recordings', pulled: 1 });
    emit('changed', { table: 'action_items', pulled: kids[2][1].length });
    return db.get('recordings', remote.id);
  } catch (err) {
    if (!(err instanceof Refused) && !err?.later && !err?.offline) console.warn('account note', err?.message ?? err);
    return null;
  }
}

export async function deletedInAccount(source, externalId, { ids = [], except = null } = {}) {
  if (linkState() !== 'mine' || typeof externalId !== 'string' || !externalId) return null;
  try {
    const ask = async (filter) => {
      const q = new URLSearchParams({ select: 'id', action: 'eq.delete', table: 'eq.recordings', ...filter, limit: '1' });
      return (await (await call(`rest/v1/activity?${q}`, { method: 'GET' })).json()).length > 0;
    };
    if (await ask({ 'before->>external_id': `eq.${externalId}`, 'before->>source': `eq.${source}`, ...(except ? { record_id: `neq.${except}` } : {}) })) return true;
    const known = ids.filter((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id));
    return known.length ? ask({ record_id: `in.(${known.join(',')})` }) : false;
  } catch {
    return null;
  }
}

export const joinedCount = () => disk.get(JOINED, 0);

export async function giveForeignNewIds() {
  if (!account().user() || linkState() !== 'mine') throw new Error('Sign in first.');
  const stuck = disk.get(STUCK, {});
  const ids = new Map();
  for (const [key, s] of Object.entries(stuck)) {
    const [table, id] = key.split(':');
    if (s.foreign && table !== 'audio') ids.set(id, newId());
  }
  if (!ids.size) return 0;
  const queued = [];
  const audio = [];
  for (const table of ORDER) {
    for (const row of await db.list(table)) {
      const next = swapIds(row, ids);
      if (next === row) continue;
      const renamed = ids.has(row.id);
      if (table === 'activity') {
        if (!renamed) continue;
        await db.adoptLog(next);
        await db.forget('activity', row.id, { current: row.updated_at ?? null });
      } else if (renamed) {
        await db.adopt(table, next, { current: null });
        await db.forget(table, row.id, { current: row.updated_at ?? null });
      } else {
        await db.adopt(table, next, { current: row.updated_at ?? null });
      }
      queued.push([table, next.id, table === 'activity' ? 'append' : 'put']);
      if (table === 'audio_files' && renamed) audio.push([row.id, next.id]);
    }
  }
  for (const [before, after] of audio) {
    const blob = await db.getBlob(before);
    if (!blob) continue;
    await db.putBlob(after, blob);
    await db.dropBlob(before, { intent: 'moved to its new id (notes used in this account)' });
    enqueueAudio([after]);
  }
  const left = {};
  for (const [key, s] of Object.entries(stuck)) {
    const [table, id] = key.split(':');
    if (s.foreign || (table === 'audio' && ids.has(id))) continue;
    left[key] = s;
  }
  disk.set(STUCK, left);
  enqueue(queued);
  retryStuck();
  return ids.size;
}
