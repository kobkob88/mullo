import { db } from '../core/db.js';
import { emit } from '../core/bus.js';
import { newId } from '../core/ids.js';
import { localDate, formatClock } from '../core/dates.js';
import { deleteTranscriptFor, transcriptFor, saveTranscript, cutSegments, saveCutTranscript } from './transcripts.js';
import { actionsFor, deleteAction, renameAction, replacedOnResummary } from './actions.js';
import { audioFilesFor, forgetAudio } from '../core/files.js';
import { deleteRequestsFor } from './agent.js';
import { mergeFixes, fixInNote } from './corrections.js';
import { noteSaved } from './funnel.js';
import { watchIdOf } from './effects-result.js';
import { recordingRow, noteUpdate, MAX_UPDATE_CHARS } from './note-rows.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SOURCES = {
  device: 'This device',
  watch: 'Watch',
};

export async function createRecording(fields) {
  const recordedAt = fields.recorded_at ?? new Date().toISOString();
  const chosen = UUID.test(String(fields.id ?? '')) && !(await db.get('recordings', fields.id)) ? fields.id : null;
  const row = recordingRow(fields, { id: chosen ?? newId(), recordedAt, localDate: localDate(new Date(recordedAt)) });
  const res = await db.put('recordings', row);
  noteSaved(row.source);
  return res.row;
}

export async function getRecording(id) {
  return db.get('recordings', id);
}

export async function listRecordings() {
  const rows = await db.list('recordings');
  return rows.sort((a, b) => (a.recorded_at < b.recorded_at ? 1 : -1));
}

export async function updateRecording(id, patch, { expected, reason, batch } = {}) {
  return db.put('recordings', { id, ...patch }, { expected, reason, batch });
}

export { MAX_UPDATE_CHARS };
export const updateReason = (by) => (by === 'ask' ? 'added an update from Ask' : by === 'mullo-ai' ? 'Mullo AI added an update' : by === 'claude' ? 'added an update from Claude' : 'added an update');

export async function addNoteUpdate(id, text, { by = 'me', batch, link = null, max = MAX_UPDATE_CHARS } = {}) {
  const update = noteUpdate(text, { by, link, max, at: new Date().toISOString(), date: localDate() });
  if (!update) return { ok: false, error: 'Write the update first.' };
  for (let tries = 0; tries < 2; tries++) {
    const rec = await getRecording(id);
    if (!rec) return { ok: false, error: 'That note is gone.' };
    const res = await db.put('recordings', { id, updates: [...(rec.updates ?? []), update] }, {
      expected: rec.updated_at, batch, reason: updateReason(by),
    });
    if (res.ok || !res.conflict) return res.ok ? { ok: true, update } : { ok: false, error: res.error ?? 'Could not add the update.' };
  }
  return { ok: false, error: 'The note changed meanwhile - try again.' };
}

export async function removeNoteUpdate(rec, updateId, { reason = 'removed an update', batch } = {}) {
  const updates = (rec.updates ?? []).filter((u) => u.id !== updateId);
  if (updates.length === (rec.updates ?? []).length) return { ok: true };
  const res = await db.put('recordings', { id: rec.id, updates }, { expected: rec.updated_at, reason, batch });
  return res.ok ? { ok: true } : { ok: false, error: res.conflict ? 'The note changed meanwhile - try again.' : (res.error ?? 'Could not remove it.') };
}

export async function renameRecording(rec, title) {
  const clean = String(title ?? '').trim();
  if (!clean) return { ok: false, error: 'A recording needs a title' };
  return db.put('recordings', { id: rec.id, title: clean, title_edited: true }, {
    expected: rec.updated_at, reason: 'renamed',
  });
}

export async function nameSpeaker(rec, label, name) {
  const speakers = { ...(rec.speakers ?? {}) };
  const clean = String(name ?? '').trim().slice(0, 40);
  if (clean) speakers[label] = clean; else delete speakers[label];
  return db.put('recordings', { id: rec.id, speakers }, { expected: rec.updated_at, reason: `named ${label}` });
}

const TEACH_FIELDS = ['title', 'summary', 'sections', 'speakers', 'transcript_fixes', 'corrections'];
export async function teachRecording(rec, patch, { reason, batch }) {
  const row = Object.fromEntries(Object.entries(patch).filter(([k]) => TEACH_FIELDS.includes(k)));
  return db.put('recordings', { id: rec.id, ...row }, { expected: rec.updated_at, reason, batch });
}

export async function keepTranscriptFixes(rec, fixes) {
  if (!fixes?.length) return null;
  return db.put('recordings', { id: rec.id, transcript_fixes: mergeFixes(rec.transcript_fixes, fixes) },
    { expected: rec.updated_at, reason: 'transcript fix kept' });
}

const FIX_MAX_CHARS = 80;
const FIX_MAX_WORDS = 8;
const cleanWords = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

export async function fixNameInNote(shown, wrong, right) {
  const heard = cleanWords(wrong);
  const meant = cleanWords(right);
  if (!heard || !meant) return { ok: false, error: 'Type the wrong name and the right one.' };
  if (heard === meant) return { ok: false, error: 'The two are the same.' };
  if ([heard, meant].some((w) => w.length > FIX_MAX_CHARS || w.split(' ').length > FIX_MAX_WORDS)) {
    return { ok: false, error: `Keep each one under ${FIX_MAX_WORDS} words.` };
  }
  const rec = await getRecording(shown.id);
  if (!rec) return { ok: false, error: 'That note is gone.' };
  const changed = { ok: false, error: 'The note changed meanwhile - have another look and try again.' };
  if (shown.updated_at && shown.updated_at !== rec.updated_at) return changed;
  const [transcript, actions] = await Promise.all([transcriptFor(rec.id), actionsFor(rec.id)]);
  const out = fixInNote({
    segments: transcript?.segments ?? [], summary: rec.summary, sections: rec.sections, actions,
    title: rec.title_edited ? null : rec.title,
  }, heard, meant);
  if (!out.count) return { ok: true, count: 0, counts: out.counts };

  const batch = newId();
  const reason = `fixed "${heard}" to "${meant}"`;
  const res = await db.put('recordings', {
    id: rec.id, summary: out.summary, sections: out.sections,
    ...(out.counts.title ? { title: out.title } : {}),
    transcript_fixes: mergeFixes(rec.transcript_fixes, [{ heard, meant }]),
  }, { expected: rec.updated_at, reason, batch });
  if (!res.ok) return changed;
  let failed = 0;
  if (out.counts.transcript) {
    const t = await saveTranscript(rec.id, out.segments, {
      language: transcript.language, origin: transcript.origin, reason, batch, expected: transcript.updated_at,
    });
    if (!t.ok) failed += 1;
  }
  for (const a of out.actions) {
    const r = await renameAction(actions.find((x) => x.id === a.id), a.label, { context: a.context, reason, batch });
    if (!r.ok) failed += 1;
  }
  return failed
    ? { ok: false, error: 'Fixed, but part of the note changed meanwhile and kept that change.', count: out.count, counts: out.counts }
    : { ok: true, count: out.count, counts: out.counts };
}

export function cutTasksToAsk(actions) {
  return (actions ?? []).filter((a) => a.origin === 'extracted' && !replacedOnResummary(a));
}

export async function cutNote(shown, { index, side, dropTasks = [] }) {
  const changed = { ok: false, error: 'The transcript changed meanwhile - have another look and try again.' };
  const transcript = await transcriptFor(shown.id);
  if (!transcript) return { ok: false, error: 'This note has no transcript.' };
  if (shown.stamp && shown.stamp !== transcript.updated_at) return changed;
  const out = cutSegments(transcript.segments, index, side, transcript.cut ?? null);
  if (!out) return { ok: false, error: side === 'end' ? 'There is nothing after this line.' : 'There is nothing before this line.' };
  const at = transcript.segments[side === 'end' ? index + 1 : index]?.start_ms;
  const when = Number.isFinite(at) ? ` at ${formatClock(at)}` : '';
  const reason = side === 'end' ? `ended the note${when}` : `started the note${when}`;
  const batch = newId();
  const asked = new Set(cutTasksToAsk(await actionsFor(shown.id)).map((a) => a.id));
  let tasks = 0;
  for (const a of await actionsFor(shown.id)) {
    if (!dropTasks.includes(a.id) || !asked.has(a.id)) continue;
    const r = await deleteAction(a, { intent: 'cut with the note', batch, reason });
    if (r?.ok) tasks += 1;
  }
  const res = await saveCutTranscript(transcript, out.kept, out.cut, { reason, batch });
  if (!res.ok) return changed;
  return { ok: true, removed: out.removed, tasks, batch };
}

export function speakerName(rec, label) {
  return (label && rec?.speakers?.[label]) || label;
}

export async function dismissNoteTagHint(rec) {
  return db.put('recordings', { id: rec.id, tag_hint_off: true }, { expected: rec.updated_at, reason: 'tag suggestion dismissed' });
}

export async function tagRecordings(ids, tagId, { reason = tagId ? 'tagged' : 'tag removed' } = {}) {
  const batch = newId();
  let tagged = 0;
  let failed = 0;
  for (const id of ids) {
    const rec = await getRecording(id);
    if (!rec || (rec.folder_id ?? null) === tagId) continue;
    const res = await db.put('recordings', { id: rec.id, folder_id: tagId }, { expected: rec.updated_at, reason, batch });
    if (res?.ok) tagged += 1; else failed += 1;
  }
  return { tagged, failed };
}

export async function findByWatchId(id) {
  return (await findByExternal('watch', id)) ?? (await db.list('recordings', (r) => r.watch_alias === id))[0] ?? null;
}

export async function findByExternal(source, externalId) {
  const rows = await db.list('recordings', (r) => r.source === source && r.external_id === externalId);
  return rows[0] ?? null;
}

export async function deleteRecordings(ids, { reason } = {}) {
  const batch = newId();
  let deleted = 0;
  let failed = 0;
  for (const id of ids) {
    const rec = await getRecording(id);
    if (!rec) continue;
    const res = await deleteRecording(rec, { reason, batch });
    if (res?.ok) deleted += 1; else failed += 1;
  }
  return { deleted, failed };
}

const RECENTS_FOR_MS = 26 * 60 * 60 * 1000;
export async function deleteRecording(rec, { reason, batch = newId() } = {}) {
  const intent = 'deleted a recording';
  for (const action of await actionsFor(rec.id)) await deleteAction(action, { intent, batch, reason });
  await deleteRequestsFor(rec.id, { intent, batch, reason });
  await deleteTranscriptFor(rec.id, { intent, batch, reason });
  for (const file of await audioFilesFor(rec.id)) await forgetAudio(file.id, { intent, batch });
  const res = await db.remove('recordings', rec.id, { intent, expected: rec.updated_at, reason, batch });
  const recent = Date.now() - Date.parse(rec.recorded_at ?? '') < RECENTS_FOR_MS;
  const watchId = watchIdOf(rec);
  if (res?.ok && watchId && (recent || rec.watch_alias)) emit('watch-note-deleted', watchId);
  return res;
}
