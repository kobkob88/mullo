import { db } from '../core/db.js';
import { newId, labelCollision } from '../core/ids.js';
import { clearTaskTags } from './actions.js';
import { effectsAllowed } from './effects.js';

export const MAX_TAG_CHARS = 30;

const COLLISION = {
  empty: 'A tag needs a name',
  label: 'Another tag already has that name',
  key: 'That name is reserved',
};

export async function listFolders() {
  const rows = await db.list('folders');
  const sorted = rows.sort((a, b) => a.label.localeCompare(b.label));
  hintCache = hintTags(sorted);
  return sorted;
}

export const MAX_TAG_WORDS = 12;
export const MAX_TAG_ABOUT = 140;
export const cleanWords = (text) => [...new Set(String(Array.isArray(text) ? text.join(',') : text ?? '')
  .split(/[,;\n]/).map((w) => w.replace(/\s+/g, ' ').trim().slice(0, 30)).filter(Boolean))].slice(0, MAX_TAG_WORDS);
export async function setTagHints(folder, { words, about }) {
  const row = { id: folder.id, words: cleanWords(words), about: String(about ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_ABOUT) };
  const res = await db.put('folders', row, { expected: folder.updated_at, reason: 'tag description changed' });
  if (res?.ok) listFolders().catch(() => {});
  return res;
}
export const hintTags = (folders) => folders
  .filter((f) => f.about || f.words?.length)
  .map((f) => ({ id: f.id, label: f.label, about: f.about ?? '', words: f.words ?? [] }));
let hintCache = [];
export const tagHintsOn = () => effectsAllowed();
export const tagsToSend = () => (tagHintsOn() ? hintCache : []);

export function wordsHit(words, text) {
  const t = ` ${String(text ?? '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return (words ?? []).some((w) => {
    const k = String(w).toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return k && t.includes(` ${k} `);
  });
}
export const ONE_TOPIC_MS = 20 * 60_000;
export const oneTopic = (rec) => Boolean(rec) && (Number(rec.duration_ms) >= ONE_TOPIC_MS || rec.template === 'meeting');

export function suggestTag(action, rec, folders, liveIds) {
  if (!action || action.tag_hint_off || action.folder_id || !['open', 'in_progress'].includes(action.status ?? 'open')) return null;
  const text = `${action.label ?? ''} ${action.context ?? ''}`;
  const byWords = folders.filter((f) => liveIds.has(f.id) && wordsHit(f.words, text)).map((f) => f.id);
  let pick = byWords;
  if (!pick.length) {
    const hint = action.tag_hint;
    if (!hint?.tag || oneTopic(rec)) return null;
    pick = [hint.tag, hint.alt];
  }
  pick = [...new Set(pick.filter((id) => id && liveIds.has(id)))].slice(0, 2);
  const here = taskTagOf(action, rec?.folder_id, liveIds) ?? (liveIds.has(rec?.tag_hint) ? rec.tag_hint : null);
  if (!pick.length || (pick.length === 1 && pick[0] === here)) return null;
  return pick;
}
export function suggestNoteTag(rec, folders, liveIds) {
  if (!rec || rec.tag_hint_off || liveTag(rec.folder_id, liveIds)) return null;
  const byWords = folders.filter((f) => liveIds.has(f.id) && wordsHit(f.words, rec.title));
  if (byWords.length === 1) return byWords[0].id;
  return liveIds.has(rec.tag_hint) ? rec.tag_hint : null;
}

export async function createFolder(label) {
  const clash = labelCollision(label, await db.list('folders'));
  if (clash) return { ok: false, error: COLLISION[clash] };
  return db.put('folders', { id: newId(), label: clean(label) });
}

export async function renameFolder(folder, label) {
  const clash = labelCollision(label, await db.list('folders'), folder.id);
  if (clash) return { ok: false, error: COLLISION[clash] };
  return db.put('folders', { id: folder.id, label: clean(label) }, { expected: folder.updated_at, reason: 'renamed' });
}

export async function deleteFolder(folder) {
  const batch = newId();
  const res = await db.remove('folders', folder.id, { intent: 'deleted a tag', expected: folder.updated_at, batch });
  if (res?.ok) await clearTaskTags(folder.id, { batch });
  return res;
}

const clean = (label) => label.trim().slice(0, MAX_TAG_CHARS);

export const UNTAGGED = 'none';
export function inTag(folderId, tag, liveIds) {
  if (!tag) return true;
  const tagged = Boolean(folderId) && liveIds.has(folderId);
  return tag === UNTAGGED ? !tagged : tagged && folderId === tag;
}

const TASK_OPEN = new Set(['open', 'in_progress']);
export function taskTagCounts(actions, recordings, liveIds, status = 'open') {
  const tagOf = new Map(recordings.map((r) => [r.id, r.folder_id ?? null]));
  const count = new Map([[UNTAGGED, 0], ...[...liveIds].map((id) => [id, 0])]);
  for (const a of actions) {
    const open = TASK_OPEN.has(a.status);
    if (status === 'open' ? !open : status === 'done' ? open : false) continue;
    const key = taskTagOf(a, tagOf.get(a.recording_id), liveIds) ?? UNTAGGED;
    count.set(key, count.get(key) + 1);
  }
  return count;
}

export function tagCounts(recordings, liveIds, actions = []) {
  const count = new Map([[UNTAGGED, 0], ...[...liveIds].map((id) => [id, 0])]);
  const moved = movedTagsByNote(actions, recordings, liveIds);
  for (const r of recordings) {
    const own = liveTag(r.folder_id, liveIds) ?? UNTAGGED;
    for (const key of new Set([own, ...(moved.get(r.id)?.keys() ?? [])])) count.set(key, count.get(key) + 1);
  }
  return count;
}

const liveTag = (id, liveIds) => (id && liveIds.has(id) ? id : null);
export function taskTagOf(action, noteTag, liveIds) {
  const own = action?.folder_id ?? null;
  if (own === UNTAGGED) return null;
  return liveTag(own, liveIds) ?? liveTag(noteTag, liveIds);
}
export function taskTagFor(noteTag, target, liveIds) {
  const note = liveTag(noteTag, liveIds);
  const want = target === UNTAGGED ? null : target;
  return note === want ? null : (want ?? UNTAGGED);
}
export const taskMovedOff = (action, noteTag, liveIds) => taskTagOf(action, noteTag, liveIds) !== liveTag(noteTag, liveIds);

export function movedTagsByNote(actions, recordings, liveIds) {
  const tagOf = new Map(recordings.map((r) => [r.id, r.folder_id ?? null]));
  const out = new Map();
  for (const a of actions) {
    if (!a.recording_id || a.status === 'cancelled' || !tagOf.has(a.recording_id)) continue;
    const noteTag = tagOf.get(a.recording_id);
    if (!taskMovedOff(a, noteTag, liveIds)) continue;
    const key = taskTagOf(a, noteTag, liveIds) ?? UNTAGGED;
    const byTag = out.get(a.recording_id) ?? new Map();
    byTag.set(key, [...(byTag.get(key) ?? []), a]);
    out.set(a.recording_id, byTag);
  }
  return out;
}
export function movedInto(tag, actions, recordings, liveIds) {
  const out = new Map();
  if (!tag) return out;
  for (const [id, byTag] of movedTagsByNote(actions, recordings, liveIds)) if (byTag.has(tag)) out.set(id, byTag.get(tag));
  return out;
}
export function taskGroups(actions, noteTag, liveIds, tagOrder = [...liveIds]) {
  const own = liveTag(noteTag, liveIds) ?? UNTAGGED;
  const by = new Map([[own, []]]);
  for (const a of actions) {
    const key = taskTagOf(a, noteTag, liveIds) ?? UNTAGGED;
    by.set(key, [...(by.get(key) ?? []), a]);
  }
  const rank = (k) => (k === own ? -1 : k === UNTAGGED ? tagOrder.length : tagOrder.indexOf(k));
  return [...by].map(([key, tasks]) => ({ key, tasks })).filter((g) => g.tasks.length || g.key === own)
    .sort((a, b) => rank(a.key) - rank(b.key));
}
export const movedPillWords = (label, n) => (n ? `${label} · ${n} to-do${n === 1 ? '' : 's'}` : label);
export const movedPillFor = (label, tasks) => movedPillWords(label, tasks.filter((a) => TASK_OPEN.has(a.status)).length);
