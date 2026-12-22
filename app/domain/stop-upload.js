import { stopUploadChoices } from './pipeline.js';
import { pushUploadPrefs, uploadPrefsAvailable, pushWatchPrefs, watchPrefsAvailable } from '../core/native-upload.js';
import { getSettings, transcriptTarget } from '../core/settings.js';
import { AUTO } from '../core/languages.js';
import { newId } from '../core/ids.js';

const REFRESH_MS = 30_000;
const MARKS_KEPT = 8;

let armed = null;
let nextId = null;
let seq = 0;
let timer = null;
const marks = new Map();

const choice = () => {
  if (armed) return armed;
  const s = getSettings();
  nextId ??= newId();
  return { noteId: nextId, language: s.listen ?? null, template: s.template ?? 'general' };
};

export async function pushStopUpload() {
  if (!uploadPrefsAvailable()) return false;
  seq += 1;
  const mine = seq;
  const c = choice();
  let built = null;
  try { built = await stopUploadChoices(c); } catch { built = null; }
  if (mine !== seq) return false;
  if (!built) { pushUploadPrefs(null); return false; }
  const ref = `p${mine}`;
  marks.set(ref, { noteId: c.noteId, mark: built.mark });
  while (marks.size > MARKS_KEPT) marks.delete(marks.keys().next().value);
  pushUploadPrefs({ ...built.prefs, ref });
  return true;
}

const refresh = () => { pushStopUpload().catch(() => {}); };
const onVisible = () => { if (globalThis.document?.visibilityState === 'visible') refresh(); };

export function upcomingNoteId() {
  if (armed) return armed.noteId;
  nextId ??= newId();
  return nextId;
}

export function armStopUpload({ language = null, template = 'general' } = {}) {
  nextId ??= newId();
  armed = { noteId: nextId, language, template };
  if (uploadPrefsAvailable()) {
    refresh();
    clearInterval(timer);
    timer = setInterval(refresh, REFRESH_MS);
    globalThis.document?.addEventListener?.('visibilitychange', onVisible);
  }
  return armed.noteId;
}

export function disarmStopUpload() {
  const was = armed;
  armed = null;
  if (was && nextId === was.noteId) nextId = null;
  clearInterval(timer);
  timer = null;
  globalThis.document?.removeEventListener?.('visibilitychange', onVisible);
  if (uploadPrefsAvailable()) refresh();
}

export function takeStopUpload(upload, { language = null } = {}) {
  if (!upload || typeof upload.id !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(upload.id)) return null;
  const asked = upload.then && typeof upload.then.template === 'string' && upload.then.template.length <= 64
    && (upload.then.write === null || upload.then.write === undefined || typeof upload.then.write === 'string')
    ? { then: { template: upload.then.template, write: upload.then.write ?? null } } : {};
  const pushed = marks.get(upload.ref)?.mark
    ?? { language: language === AUTO ? null : language ?? null, target: transcriptTarget(getSettings(), language) ?? null, ...asked };
  const check = upload.check && typeof upload.check === 'object' ? upload.check : null;
  const speech = upload.speech && Array.isArray(upload.speech.ranges) ? upload.speech : null;
  return { mark: { upload: upload.id, stop: true, ...pushed }, check, speech };
}

export function resetStopUpload() {
  armed = null;
  nextId = null;
  seq = 0;
  clearInterval(timer);
  timer = null;
  marks.clear();
}

const KEY_HEADER = /^x-mullo-own/i;
export async function pushWatchChoices({ ownServer = false } = {}) {
  if (!watchPrefsAvailable()) return false;
  const s = getSettings();
  const template = s.template ?? 'general';
  let built = null;
  if (!ownServer) {
    try { built = await stopUploadChoices({ noteId: null, language: s.listen ?? null, template }); } catch { built = null; }
  }
  const options = built?.prefs?.options;
  const keyRides = Object.keys(built?.prefs?.headers ?? {}).some((h) => KEY_HEADER.test(h));
  if (!options?.then?.template || keyRides) { pushWatchPrefs(null); return false; }
  const { note: _note, ...then } = options.then;
  pushWatchPrefs({ options: { ...options, then }, max_ms: built.prefs.max_ms ?? null, template_id: template });
  return true;
}
