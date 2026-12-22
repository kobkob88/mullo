export const fromPhone = (entry) => entry?.from === 'phone';

const nativeInbox = () => globalThis.MulloWatch ?? null;

export { watchBattery } from '../domain/note-rows.js';

export async function heldUploadIds() {
  try {
    const entries = JSON.parse((await nativeInbox()?.list?.()) || '[]');
    return entries.map((e) => e?.upload?.id).filter((id) => typeof id === 'string');
  } catch { return []; }
}

export const watchInboxAvailable = () => typeof nativeInbox()?.list === 'function';

let running = null;

let working = [];
export const watchNotesWorking = () => working;

export function drainWatchInbox(deps) {
  const inbox = deps.inbox ?? nativeInbox();
  if (typeof inbox?.list !== 'function') return Promise.resolve(0);
  running ??= drain(inbox, deps).finally(() => { running = null; });
  return running;
}

async function deletedOnWatch(inbox, deleteWatchNote) {
  if (typeof inbox.deletes !== 'function' || typeof deleteWatchNote !== 'function') return;
  const ids = JSON.parse((await inbox.deletes()) || '[]').filter((id) => typeof id === 'string');
  const done = [];
  for (const id of ids) {
    if (await deleteWatchNote(id).catch(() => false)) done.push(id);
  }
  if (done.length) inbox.deletesDone(JSON.stringify(done));
}

async function drain(inbox, { save, findExisting, fetchAudio, needsAudio, addAudio, deleteWatchNote }) {
  let saved = 0;
  await deletedOnWatch(inbox, deleteWatchNote);
  const entries = JSON.parse((await inbox.list()) || '[]');
  working = entries
    .filter((e) => typeof e?.id === 'string' && e.ai_state === 'working')
    .map((e) => ({ id: e.id, duration_ms: Number.isFinite(e.duration_ms) ? e.duration_ms : null }));
  const audioOf = (id) => (typeof inbox.audio === 'function' ? inbox.audio(id) : fetchAudio(id));
  for (const entry of entries) {
    if (typeof entry?.id !== 'string') continue;
    if (entry.ai_state === 'working') continue;
    const existing = await findExisting(entry.id, entry);
    if (existing?.wait) continue;
    if (!existing) {
      const res = await audioOf(entry.id);
      if (!res.ok) continue;
      const out = await save(entry, await res.blob());
      saved += 1;
      if (out?.audioError) continue;
    } else if (needsAudio?.(existing) && addAudio) {
      const res = await audioOf(entry.id);
      if (!res.ok) continue;
      if (!(await addAudio(existing, await res.blob(), entry))) continue;
    }
    inbox.done(entry.id);
  }
  return saved;
}
