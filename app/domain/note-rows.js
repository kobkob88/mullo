import { idFrom, newId } from '../core/ids.js';
import { cleanRepeat, nextAfter } from './repeat.js';
import { cleanPauses } from '../core/pauses.js';
import { missingTail } from '../core/coverage.js';
import { isPlausibleTask, sameTask } from './task-rules.js';

export function recordingRow(fields, { id, recordedAt, localDate }) {
  return {
    id,
    title: fields.title ?? 'Untitled',
    title_edited: false,
    source: fields.source ?? 'device',
    external_id: fields.external_id ?? null,
    recorded_at: recordedAt,
    local_date: localDate,
    duration_ms: fields.duration_ms ?? null,
    language: fields.language ?? null,
    template: fields.template ?? 'general',
    status: fields.status ?? 'processing',
    folder_id: fields.folder_id ?? null,
    summary: fields.summary ?? null,
    sections: fields.sections ?? [],
    audio_file_id: fields.audio_file_id ?? null,
    ...(fields.watch_battery ? { watch_battery: fields.watch_battery } : {}),
    ...(fields.pauses?.length ? { pauses: fields.pauses } : {}),
    ...(fields.work_device ? { work_device: fields.work_device } : {}),
    ...(fields.transcript_only ? { transcript_only: true } : {}),
    ...(fields.transcribe_job ? { transcribe_job: fields.transcribe_job } : {}),
    ...(fields.audio_check ? { audio_check: fields.audio_check } : {}),
    ...(fields.thread_parent ? { thread_parent: fields.thread_parent, ...(fields.thread_claude === true ? { thread_claude: true } : {}) } : {}),
  };
}

export function resultPatch(rec, out, { run, at, keepSummary = false }) {
  const patch = {
    status: 'ready',
    engine: out.engine,
    ai_error: out.aiError ?? null,
    processed_at: at,
    tasks_run: run,
    ...(rec.job_lost ? { job_lost: null } : {}),
  };
  if (!(keepSummary && rec.sections?.length)) patch.sections = out.sections ?? [];
  if (!(keepSummary && rec.summary)) patch.summary = out.summary ?? null;
  if ((out.model || rec.summary_model) && patch.summary !== undefined) patch.summary_model = typeof out.model === 'string' ? out.model.slice(0, 61) : null;
  if ('tag_hint' in out) patch.tag_hint = out.tag_hint ?? null;
  if (!rec.title_edited && (rec.source === 'device' || rec.source === 'watch') && out.title) patch.title = out.title;
  return patch;
}

export function partialOf(p) {
  const last = Number(p?.lastMs);
  const heard = Number(p?.heardMs);
  return Number.isFinite(last) && Number.isFinite(heard) && heard > last ? { last_ms: last, heard_ms: heard } : null;
}

export function watchBattery(entry) {
  const ok = (v) => Number.isInteger(v) && v >= 0 && v <= 100;
  return ok(entry?.battery_start) && ok(entry?.battery_end) ? { start: entry.battery_start, end: entry.battery_end } : null;
}

export function cleanSegments(segments) {
  return (segments ?? [])
    .map((s) => ({
      speaker: s.speaker ?? null,
      start_ms: Number.isFinite(s.start_ms) ? s.start_ms : null,
      end_ms: Number.isFinite(s.end_ms) ? s.end_ms : null,
      text: String(s.text ?? '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((s) => s.text);
}

export function transcriptRow(recordingId, segments, { id, language = null, origin = 'device' }) {
  return { id, recording_id: recordingId, language, origin, segments: cleanSegments(segments) };
}

export const ACTION_TYPES = {
  create_reminder: 'Reminder',
  send_message: 'Message',
  draft_email: 'Email',
};

export const STATUSES = ['open', 'in_progress', 'done', 'cancelled'];

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const validTime = (t) => typeof t === 'string' && TIME.test(t);

export function actionRow(recordingId, fields, id) {
  const label = String(fields.label ?? '').trim();
  if (!label) return null;
  const dueDate = fields.due_date ?? null;
  return {
    id,
    ...(fields.run ? { run: fields.run } : {}),
    recording_id: recordingId,
    label,
    type: ACTION_TYPES[fields.type] ? fields.type : 'create_reminder',
    priority: fields.priority ?? 'medium',
    status: STATUSES.includes(fields.status) ? fields.status : 'open',
    due_date: dueDate,
    due_time: dueDate && validTime(fields.due_time) ? fields.due_time : null,
    context: fields.context ?? null,
    origin: fields.origin ?? 'manual',
    source: fields.source ?? 'device',
    external_id: fields.external_id ?? null,
    payload: fields.payload ?? null,
    ...(fields.tag_hint?.tag ? { tag_hint: { tag: String(fields.tag_hint.tag), alt: fields.tag_hint.alt ? String(fields.tag_hint.alt) : null } } : {}),
  };
}

export function statusChange(task, status, { today, day = null, reason = null, end = false, now = new Date().toISOString() } = {}) {
  const moves = status === 'done' || (status === 'cancelled' && !end);
  const repeat = moves && task.due_date ? cleanRepeat(task.repeat, task.repeat?.start) : null;
  if (repeat) {
    const at = [task.due_date, day ?? today].filter(Boolean).sort().at(-1);
    const next = nextAfter(repeat, at);
    if (next) {
      const row = { id: task.id, due_date: next, edited: true };
      if (status === 'done') return { row, reason: reason ? `${reason}, next on ${next}` : `done for ${at}, next on ${next}`, next };
      return { row, reason: `${reason ? `${reason}, ` : ''}skipped ${at}, next on ${next}`, next, skipped: at };
    }
  }
  return { row: { id: task.id, status, edited: true, completed_at: status === 'done' ? now : null }, reason: reason ?? (end && status === 'cancelled' && task.repeat ? 'series ended' : `marked ${status}`) };
}

export const MAX_UPDATE_CHARS = 1000;
export function noteUpdate(text, { by = 'me', link = null, at, date, max = MAX_UPDATE_CHARS } = {}) {
  const clean = String(text ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
  if (!clean) return null;
  return { id: newId(), at, date, text: clean, by, ...(link ? { link } : {}) };
}

export function plannedTasks(extracted, kept = []) {
  const out = [];
  (extracted ?? []).forEach((a, n) => {
    if (!isPlausibleTask(a?.label)) return;
    if (kept.some((k) => sameTask(k, a.label))) return;
    out.push({ n, a });
  });
  return out;
}

export async function watchNoteRows({ seed, input, at, localDay, timeOfDay, claim = null }) {
  const { id: noteId, entry = {}, ai } = input ?? {};
  const ready = ai?.state === 'done' && ai.transcript?.segments?.length && ai.processed && typeof ai.processed === 'object';
  if (!ready || typeof noteId !== 'string') return null;
  const recId = await idFrom(`watch-note:${seed}`);
  const run = typeof ai.processed.job === 'string' && ai.processed.job ? ai.processed.job : await idFrom(`watch-run:${seed}`);
  const startedAt = Number.isFinite(entry.started_at) ? entry.started_at : Date.parse(at);
  const recordedAt = new Date(startedAt).toISOString();
  const durationMs = entry.duration_ms ?? null;
  const pauses = cleanPauses(entry.pauses ?? null);
  const segments = ai.transcript.segments;
  const base = recordingRow({
    title: `Watch · ${timeOfDay(recordedAt)}`, source: 'watch', external_id: noteId,
    watch_battery: watchBattery(entry), ...(pauses.length ? { pauses } : {}),
    duration_ms: durationMs, language: ai.transcript.language ?? null, template: ai.template_id ?? 'general', status: 'processing',
  }, { id: recId, recordedAt, localDate: localDay(startedAt) });
  const tail = ai.transcript.partial ?? missingTail(segments, durationMs);
  const recording = {
    ...base,
    ...(ai.check ? { audio_check: ai.check } : {}),
    ...(partialOf(tail) ? { transcript_partial: partialOf(tail) } : {}),
  };
  Object.assign(recording, resultPatch(recording, { ...ai.processed, engine: 'remote', aiError: null }, { run, at }));
  if (typeof entry.parent === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(entry.parent) && entry.parent !== noteId) {
    recording.thread_parent = entry.parent;
    if (entry.parent_claude === true) recording.thread_claude = true;
  }
  if (claim) recording.effects = claim;
  recording.created_at = at;
  const transcript = {
    ...transcriptRow(recId, segments, { id: await idFrom(`watch-transcript:${seed}`), language: ai.transcript.language ?? null, origin: ai.transcript.engine ?? 'ai' }),
    created_at: at,
  };
  const tasks = [];
  for (const { n, a } of plannedTasks(Array.isArray(ai.processed.actions) ? ai.processed.actions : [])) {
    const row = actionRow(recId, { ...a, origin: 'extracted', run }, await idFrom(`${run}:${n}`));
    if (row) tasks.push({ ...row, created_at: at });
  }
  return { recording, transcript, tasks };
}
