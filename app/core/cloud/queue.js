import { disk } from '../disk.js';
import { QUEUE, AUDIO, STUCK, BASE } from './keys.js';
import { heldBack } from './link.js';

const CHUNK = 100;
const CHUNK_BYTES = 800_000;

export function chunks(items, size = (x) => JSON.stringify(x.payload ?? x).length) {
  const out = [];
  let cur = [];
  let bytes = 0;
  for (const item of items) {
    const n = size(item);
    if (cur.length && (cur.length >= CHUNK || bytes + n > CHUNK_BYTES)) { out.push(cur); cur = []; bytes = 0; }
    cur.push(item);
    bytes += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

let version = Date.now();
export const bump = () => (version += 1);

export const queue = () => disk.get(QUEUE, {});

export function enqueue(entries) {
  const q = queue();
  for (const [table, id, op] of entries) {
    const key = `${table}:${id}`;
    q[key] = { op, v: bump() };
  }
  disk.set(QUEUE, q);
}

export function enqueueAudio(ids) {
  const a = disk.get(AUDIO, {});
  for (const id of ids) a[id] = bump();
  disk.set(AUDIO, a);
}

export function settle(storeKey, sent) {
  const q = disk.get(storeKey, {});
  const base = storeKey === QUEUE ? disk.get(BASE, {}) : null;
  for (const [key, v, row] of sent) {
    const now = q[key];
    if (now != null && (now.v ?? now) === v) {
      delete q[key];
      if (base) delete base[key];
    } else if (base && row && now?.op === 'put') base[key] = row;
  }
  disk.set(storeKey, q);
  if (base) disk.set(BASE, base);
}

export function setAside(key, op, error, { foreign = false, duplicate = false, detail = null } = {}) {
  disk.set(STUCK, { ...disk.get(STUCK, {}), [key]: {
    op, error: String(error).slice(0, 300), at: new Date().toISOString(),
    ...(detail ? { detail: String(detail).slice(0, 300) } : {}), ...(foreign ? { foreign: true } : {}), ...(duplicate ? { duplicate: true } : {}),
  } });
}

export function retryStuck() {
  const stuck = disk.get(STUCK, {});
  const keys = Object.keys(stuck);
  if (!keys.length) return;
  const split = keys.map((k) => k.split(':'));
  enqueue(split.filter(([t]) => t !== 'audio').map(([t, id]) => [t, id, stuck[`${t}:${id}`].op]));
  enqueueAudio(split.filter(([t]) => t === 'audio').map(([, id]) => id));
  disk.set(STUCK, {});
}

export const waitingKeys = () => Object.keys(queue()).filter((k) => !heldBack(k));

let again = false;
export function passAgain() { again = true; }
export function takeAgain() { const was = again; again = false; return was; }
