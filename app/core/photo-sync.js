import { disk } from './disk.js';
import { on } from './bus.js';
import { account } from './account.js';
import { photoFor, photoAt, takePhotoFromAccount, stampOldPhoto } from './profile-photo.js';

const BASE = 'echo:photo-sync:base';
const READ = 'echo:photo-sync:read';
const MISSING = 'echo:photo-sync:missing';
const READ_EVERY_MS = 60_000;
const MISSING_AGAIN_MS = 6 * 60 * 60_000;

const ms = (iso) => (iso == null ? null : (Number.isFinite(Date.parse(iso)) ? Date.parse(iso) : null));

export function decide(base, here, there) {
  const changedHere = here != null && here !== base;
  const changedThere = there != null && there !== base;
  if (changedHere && (!changedThere || here >= there)) return 'send';
  if (changedThere) return 'take';
  return 'same';
}

const missing = (res, body) => res.status === 404 || ['PGRST205', '42P01', '42703', 'PGRST204'].includes(body?.code);

let running = null;
export function syncPhoto({ force = false } = {}) {
  if (!running) running = once(force).finally(() => { running = null; });
  return running;
}

async function once(force) {
  const userId = account().user()?.id;
  if (!userId) return 'off';
  if (Date.now() - disk.get(MISSING, 0) < MISSING_AGAIN_MS) return 'missing';
  const kept = disk.get(BASE, null);
  const base = kept?.userId === userId ? kept.at : null;
  stampOldPhoto(userId);
  const here = ms(photoAt(userId));
  if (!force && here === base && Date.now() - disk.get(READ, 0) < READ_EVERY_MS) return 'later';

  const owner = `owner_id=eq.${encodeURIComponent(userId)}`;
  const row = await read(`select=photo_at&${owner}`);
  if (row === NO_COLUMN) return 'missing';
  disk.set(READ, Date.now());
  const there = ms(row?.photo_at);

  let agreed = base;
  const step = decide(base, here, there);
  if (step === 'send') {
    const put = await account().request('rest/v1/preferences?on_conflict=owner_id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ photo: photoFor(userId), photo_at: photoAt(userId) }),
    });
    if (!put.ok) {
      const err = await put.json().catch(() => null);
      if (missing(put, err)) { disk.set(MISSING, Date.now()); return 'missing'; }
      throw new Error(err?.message ?? `Your photo didn't sync (${put.status})`);
    }
    agreed = here;
  } else if (step === 'take') {
    const full = await read(`select=photo,photo_at&${owner}`);
    if (full === NO_COLUMN) return 'missing';
    if (full) takePhotoFromAccount(userId, full.photo ?? null, full.photo_at);
    agreed = ms(full?.photo_at) ?? there;
  }
  disk.set(BASE, { userId, at: agreed });
  return step === 'same' ? 'same' : 'synced';
}

const NO_COLUMN = Symbol('no photo column');
async function read(query) {
  const res = await account().request(`rest/v1/preferences?${query}`);
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (missing(res, body)) { disk.set(MISSING, Date.now()); return NO_COLUMN; }
    throw new Error(body?.message ?? `Your photo didn't sync (${res.status})`);
  }
  disk.remove(MISSING);
  return Array.isArray(body) ? body[0] ?? null : null;
}

export function watchPhoto(soon) {
  return on('photo', (userId) => {
    const kept = disk.get(BASE, null);
    if (kept?.userId === userId && kept.at === ms(photoAt(userId))) return;
    soon();
  });
}

export function forgetPhotoSync() {
  for (const k of [BASE, READ, MISSING]) disk.remove(k);
}
