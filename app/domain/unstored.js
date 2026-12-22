import { saveCapturedAudio, addAudioTo } from './capture.js';
import { getRecording } from './recordings.js';
import { transcribeAndSummarise } from './jobs.js';
import { newId } from '../core/ids.js';

export const STORAGE_FULL = 'Your phone’s storage is full, so this recording isn’t stored yet. Free up some space, then tap Try again. Keep Mullo open until then.';
const NOT_STORED = (why) => `This recording isn’t stored yet (${why}). Tap Try again. Keep Mullo open until then.`;
export const isStorageFull = (err) => err?.name === 'QuotaExceededError' || /quota|no space|storage (is )?full|disk (is )?full/i.test(String(err?.message ?? ''));
export const unstoredWords = (err) => (isStorageFull(err) ? STORAGE_FULL : NOT_STORED(String(err?.message ?? err ?? 'unknown error')));

const kept = new Map();

export const unstoredList = () => [...kept.values()].map(({ key, recId, error, at, args }) => ({
  key, recId, at, durationMs: args.durationMs ?? null, title: args.title ?? null, message: unstoredWords(error),
}));

function keep({ args, recId, ai = false, error, saved }) {
  const key = newId();
  kept.set(key, { key, args, recId, ai, error, saved, at: new Date().toISOString() });
  console.warn(`recording not stored: ${error?.name ?? ''} ${error?.message ?? error}`);
  return { ok: false, key, message: unstoredWords(error) };
}

async function rowFor(args) {
  if (!args.id) return null;
  try { return await getRecording(args.id); } catch { return null; }
}

export async function saveRecording(args, { saved = () => {} } = {}) {
  let out;
  try {
    out = await saveCapturedAudio(args);
  } catch (error) {
    return keep({ args, recId: (await rowFor(args))?.id ?? null, error, saved });
  }
  if (out.audioError && args.blob) return keep({ args, recId: out.rec.id, ai: out.ai, error: out.audioError, saved });
  saved();
  return { ok: true, rec: out.rec, ai: out.ai };
}

export async function retryUnstored(key) {
  const e = kept.get(key);
  if (!e) return { ok: true, gone: true };
  try {
    const rec = e.recId ? await getRecording(e.recId) : await rowFor(e.args);
    if (rec) {
      if (!(await addAudioTo(rec, e.args.blob, e.args.durationMs ?? null))) throw new Error('the note changed meanwhile');
      if (e.ai && !rec.transcript_only) transcribeAndSummarise(rec.id, { language: e.args.language });
    } else {
      const out = await saveCapturedAudio(e.args);
      if (out.audioError) { e.recId = out.rec.id; e.ai = out.ai; throw out.audioError; }
    }
  } catch (error) {
    e.error = error;
    return { ok: false, message: unstoredWords(error) };
  }
  kept.delete(key);
  try { e.saved(); } catch {  }
  return { ok: true };
}

export function discardUnstored(key) {
  const e = kept.get(key);
  if (!e) return false;
  kept.delete(key);
  try { e.saved(); } catch {  }
  return true;
}

export const LOW_SPACE_BYTES = 50 * 1024 * 1024;
export const LOW_SPACE = 'Your phone is almost out of storage. Free up some space so this recording can be stored.';
export const lowSpace = (estimate) => {
  const quota = Number(estimate?.quota);
  const usage = Number(estimate?.usage) || 0;
  return Number.isFinite(quota) && quota > 0 && quota - usage < LOW_SPACE_BYTES;
};
let askedPersist = false;
export async function checkSpace(storage = globalThis.navigator?.storage) {
  if (!storage) return null;
  try {
    if (!askedPersist && typeof storage.persist === 'function') {
      askedPersist = true;
      if (!(await storage.persisted?.())) await storage.persist();
    }
  } catch {  }
  try {
    return lowSpace(await storage.estimate?.()) ? LOW_SPACE : null;
  } catch {
    return null;
  }
}
