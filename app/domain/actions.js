import { db } from '../core/db.js';
import { newId, idFrom } from '../core/ids.js';
import { cleanRepeat } from './repeat.js';
import { localDate } from '../core/dates.js';
import { listable } from './claude-question.js';
import { ACTION_TYPES, STATUSES, validTime, actionRow, plannedTasks, statusChange } from './note-rows.js';

export { ACTION_TYPES, STATUSES, validTime };

export function taskContext(action) {
  const text = String(action?.context ?? '').trim();
  const label = String(action?.label ?? '').trim();
  return text && text.toLocaleLowerCase() !== label.toLocaleLowerCase() ? text : null;
}

export async function actionsFor(recordingId) {
  return db.list('action_items', (a) => a.recording_id === recordingId);
}

export async function getAction(id) {
  return db.get('action_items', id);
}

export async function listActions() {
  return db.list('action_items');
}
export const listedActions = async () => listable(await listActions());

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function addAction(recordingId, fields, { reason, batch } = {}) {
  const row = actionRow(recordingId, fields, fields.id ?? newId());
  if (!row) return { ok: false, error: 'An action needs a label' };
  return db.put('action_items', row, { reason, batch });
}

export async function setActionStatus(action, status, { reason, batch, day = null, end = false } = {}) {
  if (!STATUSES.includes(status)) throw new Error(`Unknown status ${status}`);
  const change = statusChange(action, status, { today: localDate(), day, reason, end });
  const res = await db.put('action_items', change.row, { expected: action.updated_at, reason: change.reason, batch });
  if (!change.next) return res;
  return res?.ok === false ? res : { ...(res ?? { ok: true }), next: change.next, ...(change.skipped ? { skipped: change.skipped } : {}) };
}

export async function setActionRepeat(action, repeat, { batch } = {}) {
  const clean = repeat ? cleanRepeat(repeat, repeat.start ?? action.due_date) : null;
  if (repeat && !clean) return { ok: false, error: "That repeat can't be used." };
  return db.put('action_items', { id: action.id, repeat: clean, edited: true },
    { expected: action.updated_at, reason: clean ? 'repeats' : 'stops repeating', batch });
}

export async function renameAction(action, label, { context, reason = 'renamed', batch } = {}) {
  const clean = String(label ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return { ok: false, error: 'A task needs some words' };
  const row = { id: action.id, label: clean, edited: true };
  if (context !== undefined) row.context = context;
  return db.put('action_items', row, { expected: action.updated_at, reason, batch });
}

export async function setActionType(action, type) {
  if (!ACTION_TYPES[type]) return { ok: false, error: 'Unknown kind of task' };
  if (type === action.type) return { ok: true };
  const kind = ACTION_TYPES[type].toLowerCase();
  return db.put('action_items', { id: action.id, type, edited: true }, { expected: action.updated_at, reason: `now ${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}` });
}

export async function setActionDue(action, dueDate, { reason, batch } = {}) {
  const due = dueDate ?? null;
  if (due !== null && !DATE.test(due)) return { ok: false, error: 'Not a date' };
  if (due === (action.due_date ?? null)) return { ok: true };
  const row = { id: action.id, due_date: due, edited: true };
  if (!due && action.due_time) row.due_time = null;
  return db.put('action_items', row, { expected: action.updated_at, reason: reason ?? (due ? `moved to ${due}` : 'date removed'), batch });
}

export async function setActionTime(action, dueTime) {
  const time = dueTime || null;
  if (time !== null && !validTime(time)) return { ok: false, error: 'Not a time' };
  if (time !== null && !action.due_date) return { ok: false, error: 'Pick a day first' };
  if (time === (action.due_time ?? null)) return { ok: true };
  return db.put('action_items', { id: action.id, due_time: time, edited: true }, { expected: action.updated_at, reason: time ? `reminder at ${time}` : 'time removed' });
}

export async function setActionWhen(action, dueDate, dueTime, { reason } = {}) {
  if (!DATE.test(dueDate ?? '') || !validTime(dueTime)) return { ok: false, error: 'Not a date and time' };
  if (dueDate === action.due_date && dueTime === action.due_time) return { ok: true };
  return db.put('action_items', { id: action.id, due_date: dueDate, due_time: dueTime, edited: true },
    { expected: action.updated_at, reason: reason ?? `moved to ${dueDate} ${dueTime}` });
}

export async function setActionDraft(action, draft, { reason, edited = false } = {}) {
  const payload = { ...(action.payload ?? {}) };
  if (draft) payload.draft = draft;
  else delete payload.draft;
  return db.put('action_items', { id: action.id, payload, ...(edited ? { edited: true } : {}) },
    { expected: action.updated_at, reason: reason ?? (draft ? 'draft kept' : 'draft removed') });
}

export async function setActionCheckin(action, checkin, { reason = 'not yet' } = {}) {
  return db.put('action_items', { id: action.id, payload: { ...(action.payload ?? {}), checkin } }, { expected: action.updated_at, reason });
}

export async function setActionExpected(action, expected, { reason = 'waiting' } = {}) {
  return db.put('action_items', { id: action.id, payload: { ...(action.payload ?? {}), expected } }, { expected: action.updated_at, reason });
}

export async function setActionTag(action, folderId, { reason, batch } = {}) {
  const tag = folderId ?? null;
  if ((action.folder_id ?? null) === tag) return { ok: true, same: true };
  return db.put('action_items', { id: action.id, folder_id: tag, edited: true },
    { expected: action.updated_at, reason: reason ?? (tag ? 'moved to a tag' : 'follows its note\'s tag'), batch });
}
export async function dismissTagHint(action) {
  return db.put('action_items', { id: action.id, tag_hint_off: true }, { expected: action.updated_at, reason: 'tag suggestion dismissed' });
}
export async function clearTaskTags(folderId, { batch } = {}) {
  let cleared = 0;
  for (const a of await db.list('action_items', (x) => x.folder_id === folderId)) {
    if ((await db.put('action_items', { id: a.id, folder_id: null }, { expected: a.updated_at, reason: 'its tag was deleted', batch }))?.ok) cleared += 1;
  }
  return cleared;
}

export async function moveAction(action, recordingId, { reason, batch } = {}) {
  return db.put('action_items', { id: action.id, recording_id: recordingId }, { expected: action.updated_at, reason, batch });
}

export async function deleteAction(action, { intent = 'deleted an action', batch, reason } = {}) {
  return db.remove('action_items', action.id, { intent, expected: action.updated_at, batch, reason });
}

export const replacedOnResummary = (a) => a.origin === 'extracted' && a.status === 'open' && !a.edited;

export async function replaceExtracted(recordingId, extracted, { engine, run = null }) {
  const current = await actionsFor(recordingId);
  const batch = newId();
  const draftKey = (type, label) => `${type}|${String(label).trim().toLocaleLowerCase()}`;
  const drafts = new Map();
  for (const a of current) {
    if (replacedOnResummary(a) && !(run && a.run === run)) {
      if (a.payload?.draft) drafts.set(draftKey(a.type, a.label), a.payload.draft);
      await deleteAction(a, { intent: 're-processed a recording', batch });
    }
  }
  const kept = (await actionsFor(recordingId)).map((a) => a.label);
  for (const { n, a } of plannedTasks(extracted, kept)) {
    const id = run ? await idFrom(`${run}:${n}`) : null;
    if (id && (await getAction(id))) continue;
    const draft = drafts.get(draftKey(ACTION_TYPES[a.type] ? a.type : 'create_reminder', a.label));
    await addAction(recordingId, { ...a, origin: 'extracted', ...(id ? { id, run } : {}), ...(draft ? { payload: { ...(a.payload ?? {}), draft } } : {}) }, { reason: `extracted by ${engine}` });
  }
}
