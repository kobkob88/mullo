import { db } from '../db.js';
import { disk } from '../disk.js';
import { emit } from '../bus.js';
import { newId } from '../ids.js';
import { toServerRow, fromServerRow } from '../server-rows.js';
import { BASE, TAKES } from './keys.js';
import { linkState } from './link.js';
import { Refused, call, json, accountRows } from './transport.js';
import { adoptRow, sameJson } from './conflicts.js';

export const underServerClaim = (row) => row?.effects?.state === 'checking' && row.effects.by === 'server';
export const serverSettled = (row) => row?.effects?.state === 'done' && row.effects.by === 'server';
const msOf = (s) => Date.parse(s ?? '') || 0;
export const CLAIM_GIVE_UP_MS = 7 * 60_000;
let passState = null;
export function usePassState(fn) { passState = fn; }
export const HELD_AGAIN_MS = 30_000;
let heldForServer = false;
export const wasHeldForServer = () => heldForServer;
export function clearHeldForServer() { heldForServer = false; }

async function takeAccountRow(remote) {
  if (!(await adoptRow('recordings', remote, disk.get(BASE, {})))) return null;
  let now = await db.get('recordings', remote.id);
  if (!now) return null;
  if (!sameJson(now.effects, remote.effects) || (remote.answers && !sameJson(now.answers, remote.answers))) {
    const next = { ...now, effects: remote.effects ?? null, ...(remote.answers ? { answers: remote.answers } : {}) };
    if (!(await db.adopt('recordings', next, { current: now.updated_at ?? null })).ok) return null;
    const key = `recordings:${remote.id}`;
    const base = disk.get(BASE, {});
    if (base[key]) disk.set(BASE, { ...base, [key]: { ...base[key], effects: next.effects, ...(next.answers ? { answers: next.answers } : {}) } });
    now = next;
  }
  emit('changed', { table: 'recordings', pulled: 1 });
  return now;
}

export async function afterServerPass(row) {
  let state = null;
  try { state = passState && row.external_id ? await passState(row.external_id) : null; } catch { state = null; }
  if (state !== 'over' && Date.now() - msOf(row.effects.at) <= CLAIM_GIVE_UP_MS) { heldForServer = true; return null; }
  let remote;
  try {
    [remote] = await accountRows('recordings', { id: `eq.${row.id}` });
  } catch (err) {
    if (err instanceof Refused) { heldForServer = true; return null; }
    throw err;
  }
  if (!remote) return row;
  if (!underServerClaim(remote)) {
    const now = await takeAccountRow(remote);
    if (!now) heldForServer = true;
    return now;
  }
  if (!(await adoptRow('recordings', remote, disk.get(BASE, {})))) { heldForServer = true; return null; }
  return db.get('recordings', row.id);
}

export async function settledFirst(row, key) {
  if (!underServerClaim(disk.get(BASE, {})[key]) || underServerClaim(row)) return row;
  let remote;
  try {
    [remote] = await accountRows('recordings', { id: `eq.${row.id}` });
  } catch (err) {
    if (err instanceof Refused) return row;
    throw err;
  }
  if (!serverSettled(remote) || sameJson(remote.effects, row.effects)) return row;
  return (await takeAccountRow(remote)) ?? row;
}

export async function claimInAccount(id) {
  if (linkState() !== 'mine') return null;
  try {
    const [remote] = await accountRows('recordings', { id: `eq.${id}` });
    if (!remote) return null;
    if (underServerClaim(remote)) return 'claimed';
    return (await takeAccountRow(remote)) ? 'settled' : null;
  } catch {
    return null;
  }
}

const takeMark = (id) => disk.get(TAKES, {})[id] ?? null;
export const pendingTake = (id) => Boolean(takeMark(id));
function setTakeMark(id, mark) {
  const held = disk.get(TAKES, {});
  if (mark) held[id] = mark; else delete held[id];
  disk.set(TAKES, held);
}
export async function takeLeftInAccount(id) {
  if (linkState() !== 'mine') return null;
  const ours = async (row) => {
    if (!(await takeAccountRow(row))) await takeAccountRow(row);
    setTakeMark(id, null);
    return true;
  };
  try {
    const [remote] = await accountRows('recordings', { id: `eq.${id}` });
    if (!remote) return null;
    if (remote.effects?.auto === 'done' && takeMark(id) && remote.effects.auto_taken === takeMark(id)) return ours(remote);
    if (remote.effects?.state !== 'done' || remote.effects.auto !== 'device') {
      setTakeMark(id, null);
      await takeAccountRow(remote);
      return false;
    }
    const mark = takeMark(id) ?? newId();
    setTakeMark(id, mark);
    const after = { ...remote, effects: { ...remote.effects, auto: 'done', auto_taken: mark } };
    let res;
    try {
      res = await call(`rest/v1/recordings?id=eq.${id}&updated_at=eq.${encodeURIComponent(String(remote.updated_at ?? ''))}`, {
        method: 'PATCH', headers: { ...json, Prefer: 'return=representation' }, body: JSON.stringify({ extra: toServerRow('recordings', after).extra }),
      });
    } catch (err) {
      if (err instanceof Refused) { setTakeMark(id, null); return null; }
      const [now] = await accountRows('recordings', { id: `eq.${id}` });
      if (now?.effects?.auto === 'done' && now.effects.auto_taken === mark) return ours(now);
      if (now) { setTakeMark(id, null); await takeAccountRow(now); return now.effects?.auto === 'device' ? null : false; }
      return null;
    }
    const [row] = ((await res.json()) ?? []).map((r) => fromServerRow('recordings', r));
    if (row) return ours(row);
    setTakeMark(id, null);
    const [now] = await accountRows('recordings', { id: `eq.${id}` });
    if (now) await takeAccountRow(now);
    return false;
  } catch {
    return null;
  }
}
