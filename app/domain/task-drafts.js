import { getAction, actionsFor, setActionDraft } from './actions.js';
import { getRecording } from './recordings.js';
import { draftForTask, canChat, newChat, getThread } from './chat.js';
import { aiEngineOn } from './pipeline.js';
import { DRAFT_KIND, draftOf, addressIn } from './one-tap.js';
import { getSettings } from '../core/settings.js';
import { canSeePrivate } from '../core/auth.js';
import { emit } from '../core/bus.js';

const OPEN = new Set(['open', 'in_progress']);
export const MAX_AUTO = 5;

const making = new Set();
export const isDrafting = (id) => making.has(id);
export const canDraft = () => canChat() && aiEngineOn();
export const wantsDraft = (a) => Boolean(a && OPEN.has(a.status) && DRAFT_KIND[a.type] && !draftOf(a));

const now = () => new Date().toISOString();
const clean = (s, n) => String(s ?? '').replace(/\r\n?/g, '\n').trim().slice(0, n);

export async function makeDraft(id, { redo = false } = {}) {
  if (making.has(id)) return { ok: false, error: 'Already writing it.' };
  if (!canDraft()) return { ok: false, error: 'Drafting needs the AI: sign in to Mullo.' };
  const task = await getAction(id);
  if (!task) return { ok: false, error: 'That task is gone.' };
  if (!DRAFT_KIND[task.type]) return { ok: false, error: 'Only email and message tasks get a draft.' };
  if (!redo && draftOf(task)) return { ok: true };
  const rec = task.recording_id ? await getRecording(task.recording_id) : null;
  if (!rec) return { ok: false, error: 'The note this task came from is gone.' };
  making.add(id);
  emit('drafting', { id });
  try {
    const { draft, noteText } = await draftForTask(rec, task, { includeTranscripts: canSeePrivate('search') });
    const fresh = await getAction(id);
    if (!fresh || !OPEN.has(fresh.status)) return { ok: false, error: 'That task changed meanwhile.' };
    const old = draftOf(fresh);
    if (old && !redo) return { ok: true };
    const kind = DRAFT_KIND[fresh.type] ?? draft.kind;
    const res = await setActionDraft(fresh, {
      kind,
      to: kind === 'email' ? (old?.to || addressIn(noteText, fresh.context, fresh.label)) : '',
      subject: kind === 'message' ? null : draft.subject,
      body: draft.body,
      made_at: now(),
      edited_at: null,
    }, { reason: redo ? 'draft written again' : 'draft written' });
    return res.ok === false ? { ok: false, error: 'That task changed meanwhile - try again.' } : { ok: true };
  } catch (err) {
    return { ok: false, error: `Couldn't write the draft: ${err?.message ?? err}` };
  } finally {
    making.delete(id);
    emit('drafting', { id });
  }
}

export async function autoDraft(recordingId) {
  if (!getSettings().autoDrafts || !canDraft()) return 0;
  const tasks = (await actionsFor(recordingId)).filter((a) => a.origin === 'extracted' && wantsDraft(a)).slice(0, MAX_AUTO);
  let made = 0;
  for (const t of tasks) if ((await makeDraft(t.id)).ok) made += 1;
  return made;
}

export async function editDraft(id, fields) {
  const task = await getAction(id);
  const d = draftOf(task);
  if (!d) return { ok: false, error: 'That draft is gone.' };
  const stored = task.payload.draft;
  const next = { ...stored, kind: d.kind, edited_at: now() };
  if ('to' in fields && d.kind === 'email') next.to = clean(fields.to, 320).replace(/\s+/g, '');
  if ('subject' in fields && d.kind === 'email') next.subject = clean(fields.subject, 200).replace(/\n+/g, ' ') || null;
  if ('body' in fields) next.body = clean(fields.body, 12_000);
  if (!next.body) return { ok: false, error: 'A draft needs some text.' };
  if ((next.to ?? '') === (stored.to ?? '') && (next.subject ?? null) === (stored.subject ?? null) && next.body === stored.body) return { ok: true };
  const res = await setActionDraft(task, next, { reason: 'draft edited', edited: true });
  return res.ok === false ? { ok: false, error: 'It changed meanwhile - your text is still in the box, save again.' } : { ok: true };
}

export async function markDraftShared(id) {
  const task = await getAction(id);
  if (!draftOf(task)) return { ok: false, error: 'That draft is gone.' };
  if (task.payload.draft.shared_at) return { ok: true, same: true };
  const res = await setActionDraft(task, { ...task.payload.draft, shared_at: now() }, { reason: 'draft shared' });
  return res.ok === false ? { ok: false, error: 'It changed meanwhile.' } : { ok: true };
}

export async function draftToAsk(id) {
  const task = await getAction(id);
  const d = draftOf(task);
  if (!d || !task.recording_id) return { ok: false, error: 'That draft is gone.' };
  newChat({
    focus: task.recording_id,
    task: task.id,
    messages: [{
      role: 'assistant',
      text: `The ${d.kind} for "${task.label}". Tell me what to change: "shorter", "more formal", "in Spanish".`,
      found: true, sources: [task.recording_id], draft: { kind: d.kind, subject: d.subject, body: d.body }, at: now(),
    }],
  });
  return { ok: true, recordingId: task.recording_id };
}

export async function useChatDraft(index) {
  const thread = getThread();
  const d = thread.messages[index]?.draft;
  if (!thread.task || !d) return { ok: false, error: 'That draft is gone.' };
  const task = await getAction(thread.task);
  if (!task) return { ok: false, error: 'That task is gone.' };
  const old = draftOf(task);
  const stored = task.payload?.draft ?? {};
  const kind = old?.kind ?? DRAFT_KIND[task.type] ?? 'email';
  const res = await setActionDraft(task, {
    kind,
    to: typeof stored.to === 'string' ? stored.to : '',
    subject: kind === 'message' ? (stored.subject ?? null) : (d.subject ?? stored.subject ?? null),
    body: String(d.body),
    made_at: old?.made_at ?? now(),
    edited_at: now(),
  }, { reason: 'draft changed in Ask', edited: true });
  return res.ok === false ? { ok: false, error: 'The task changed meanwhile - try again.' } : { ok: true, task };
}
