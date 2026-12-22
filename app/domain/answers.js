import { getRecording, updateRecording, listRecordings } from './recordings.js';
import { askOnce, canChat } from './chat.js';
import { getSettings } from '../core/settings.js';
import { canSeePrivate } from '../core/auth.js';
import { emit } from '../core/bus.js';
import { questionKey as key, FEED_DAYS, askingFresh } from './mullo-ai-feed.js';

const LEFT_OVER_NOTES = 5;
const running = new Set();

let allowed = () => false;
export function useAnswers({ on } = {}) { if (on) allowed = on; }
export const answersAllowed = () => canChat() && Boolean(allowed());

const staleClaim = (x, now) => x.state === 'asking' && !askingFresh(x, now);
const askable = (x, force, now) => (x.state === 'waiting' || staleClaim(x, now)) && (force || !x.why);
const LEFT_OVER_GRACE_MS = 2 * 60e3;
const ours = (claim) => (x) => x.state === 'asking' && x.asking_at === claim;

let lastClaim = 0;
function claimStamp() {
  lastClaim = Math.max(Date.now(), lastClaim + 1);
  return new Date(lastClaim).toISOString();
}

async function patchQuestion(id, q, change) {
  const k = key(q);
  for (let tries = 0; tries < 3; tries++) {
    const now = await getRecording(id);
    if (!now) return { ok: false, error: 'That note is gone.' };
    let hit = false;
    const answers = (now.answers ?? []).map((x) => {
      if (key(x.q) !== k) return x;
      const patch = change(x);
      if (!patch) return x;
      hit = true;
      return { ...x, ...patch };
    });
    if (!hit) return { ok: true, stale: true };
    const res = await updateRecording(id, { answers }, { expected: now.updated_at, reason: 'Mullo AI' });
    if (res.ok) return { ok: true };
    if (!res.conflict) return { ok: false, error: res.error ?? 'Could not save that - try again.' };
  }
  return { ok: false, error: 'The note changed meanwhile - try again.' };
}

export async function answerWaiting(recId, { force = false, settledBefore = null, only = null } = {}) {
  if (!answersAllowed()) return { ok: false, skipped: true, why: 'off', answered: 0 };
  if (!force && getSettings().effectsAnswers === false) return { ok: false, skipped: true, why: 'switch', answered: 0 };
  if (running.has(recId)) return { ok: false, skipped: true, why: 'busy', answered: 0 };
  running.add(recId);
  try {
    const rec = await getRecording(recId);
    const seen = new Set((rec?.answers ?? []).filter((x) => x.state === 'answered').map((x) => key(x.q)));
    const settled = (x) => settledBefore == null || (Date.parse(x.at ?? '') || 0) <= settledBefore;
    const mine = (x) => only == null || key(x.q) === key(only);
    const todo = (rec?.answers ?? []).filter((x) => askable(x, force, Date.now()) && settled(x) && mine(x) && !seen.has(key(x.q)) && seen.add(key(x.q)));
    let answered = 0;
    let unsaved = 0;
    let error = null;
    for (const x of todo) {
      const claim = claimStamp();
      const claimed = await patchQuestion(recId, x.q, (e) => (askable(e, force, Date.now()) ? { state: 'asking', asking_at: claim } : null));
      if (!claimed.ok) { error = claimed.error; continue; }
      if (claimed.stale) continue;
      const res = await askOnce(x.q, { includeTranscripts: canSeePrivate('search') });
      if (res.ok) {
        const saved = await patchQuestion(recId, x.q, (e) => (ours(claim)(e)
          ? { a: res.answer, sources: res.sources, state: 'answered', answered_at: new Date().toISOString(), why: null, asking_at: null }
          : null));
        if (saved.ok && !saved.stale) answered += 1;
        else if (!saved.ok) { unsaved += 1; error = saved.error; }
        continue;
      }
      const why = res.later ? null : res.limit ? 'limit' : 'failed';
      const back = await patchQuestion(recId, x.q, (e) => (ours(claim)(e) ? { state: 'waiting', why, asking_at: null } : null));
      if (!back.ok) error = back.error;
      if (res.later) {
        emit('answers', { id: recId, answered });
        return { ok: false, answered, later: true, error: res.error };
      }
      if (res.limit) {
        emit('answers', { id: recId, answered });
        return { ok: false, answered, limit: true, error: res.error };
      }
    }
    if (todo.length) emit('answers', { id: recId, answered });
    if (unsaved) return { ok: false, answered, error: `Could not save ${unsaved === 1 ? 'an answer' : `${unsaved} answers`}; ${error ?? 'try again'}` };
    return error ? { ok: false, answered, error } : { ok: true, answered };
  } finally {
    running.delete(recId);
  }
}

export async function answerLeftOver({ now = Date.now() } = {}) {
  if (!answersAllowed()) return { ok: false, skipped: true, why: 'off', answered: 0, notes: 0 };
  const from = now - FEED_DAYS * 24 * 3600e3;
  const notes = (await listRecordings())
    .filter((r) => (Date.parse(r.recorded_at ?? '') || 0) >= from
      && (r.answers ?? []).some((x) => askable(x, false, now) && now - (Date.parse(x.at ?? '') || 0) > LEFT_OVER_GRACE_MS))
    .slice(0, LEFT_OVER_NOTES);
  let answered = 0;
  for (const r of notes) {
    try { answered += (await answerWaiting(r.id, { settledBefore: now - LEFT_OVER_GRACE_MS }))?.answered ?? 0; } catch (err) { console.warn(err); }
  }
  return { ok: true, answered, notes: notes.length };
}

export async function dismissQuestion(recId, q) {
  const res = await patchQuestion(recId, q, (x) => (x.state === 'dismissed' ? null : { state: 'dismissed', asking_at: null }));
  if (!res?.ok) return { ok: false, error: res?.error ?? 'Could not save that - try again.' };
  return res.stale ? { ok: true, stale: true } : { ok: true };
}
