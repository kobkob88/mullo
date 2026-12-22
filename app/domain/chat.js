import { pickContext, recordingForAI } from './ask.js';
import { getRecording, listRecordings, addNoteUpdate } from './recordings.js';
import { listFolders, inTag, UNTAGGED } from './folders.js';
import { actionsFor, listActions, getAction, setActionDue, setActionStatus, addAction, validTime } from './actions.js';
import { repeatsEvery } from './repeat.js';
import { transcriptFor, listTranscripts } from './transcripts.js';
import { localDate } from '../core/dates.js';
import { countQuestion } from '../core/usage.js';
import { noteQuestions, ASK_LIMIT_CODE } from '../core/ai-plan.js';
import { disk } from '../core/disk.js';
import { newId } from '../core/ids.js';
import { draftRequest } from './one-tap.js';
import { memoryToSend, getSettings } from '../core/settings.js';
import { account } from '../core/account.js';
import { notNow, effectsAllowed, applyProposal, threadsOf, relatedRefs, relatedOf } from './effects.js';
import { requestsFor } from './agent.js';

let saver = null;
export function useNoteSaver(s) { saver = s?.save && s?.undo ? s : null; }
export const canSaveNotes = () => Boolean(saver);
export const autoSavesNotes = (s = getSettings()) => canSaveNotes() && s.effectsOn === true && s.effectsAutoClose === true && effectsAllowed();
const tagOf = (thread) => (thread.tag && thread.tag !== UNTAGGED ? thread.tag : null);
export const SAVED_LINE = 'Saved as a note.';
export const OFFER_LINE = 'That sounds like something to keep. Save it as a note, and Mullo will find its to-dos and connect it to your other notes.';

const withMemory = (payload) => {
  const memory = memoryToSend();
  const me = account().on ? account().user()?.name ?? null : null;
  return { ...payload, ...(memory.length ? { memory } : {}), ...(me ? { me } : {}) };
};

const KEY = 'echo:chat';
export const MAX_KEPT = 60;
export const HISTORY = 10;
const KINDS = ['email', 'message', 'document'];

let engine = null;
export function useChat(e) { engine = e?.chat ? e : null; }
export const canChat = () => Boolean(engine);

const fresh = (focus = null, task = null, messages = [], tag = null) => ({ id: newId(), focus, task, messages, tag });

export function getThread() {
  const t = disk.get(KEY, null);
  if (t && typeof t.id === 'string' && Array.isArray(t.messages)) return { id: t.id, focus: t.focus ?? null, task: t.task ?? null, tag: t.tag ?? null, messages: t.messages };
  return newChat();
}

function save(t) { disk.set(KEY, { id: t.id, focus: t.focus, task: t.task ?? null, tag: t.tag ?? null, messages: t.messages.slice(-MAX_KEPT) }); }

export function newChat({ focus = null, task = null, messages = [], tag = null } = {}) {
  const t = fresh(focus, task, messages, focus ? null : tag);
  save(t);
  return t;
}

export function askAboutTag(tag = null) {
  const t = getThread();
  return (t.tag ?? null) === (tag ?? null) ? t : newChat({ tag });
}

export function askAbout(id) {
  return getThread();
}

export async function draftForTask(recording, task, { includeTranscripts = true } = {}) {
  if (!engine) throw new Error('Drafting needs the AI engine.');
  if (recording.transcript_only) throw new Error("This note is transcript only. Send it to Mullo's server for a summary first.");
  const [actions, transcript] = await Promise.all([actionsFor(recording.id), includeTranscripts ? transcriptFor(recording.id) : null]);
  const one = recordingForAI(recording, { actions, transcript, includeTranscripts });
  if (!one.summary && !one.transcript) throw new Error('The note has nothing to write from yet.');
  const out = await engine.chat(withMemory({ messages: [{ role: 'user', text: draftRequest(task) }], today: localDate(), recordings: [one], focus: true, purpose: 'draft' }));
  const draft = cleanDraft(out?.draft);
  if (!draft) throw new Error('The AI wrote no draft - try again.');
  return { draft, noteText: [one.summary, one.transcript].filter(Boolean).join('\n') };
}

export const draftAsText = (d) => (d.subject ? `${d.subject}\n\n${d.body}` : d.body);

const cleanDraft = (d) => (d && KINDS.includes(d.kind) && String(d.body ?? '').trim()
  ? { kind: d.kind, subject: d.subject ? String(d.subject) : null, body: String(d.body) }
  : null);

export const TRANSCRIPT_ONLY_LEFT_OUT = 'Transcript only notes are left out of Ask.';

export const MAX_LINKED = 5;
export function linkedTo(recordings, id) {
  const live = recordings.filter((r) => !r.transcript_only);
  const thread = [...threadsOf(live).values()].find((list) => list.some((r) => r.id === id)) ?? [];
  const byId = new Map(live.map((r) => [r.id, r]));
  const rec = byId.get(id);
  const related = [...relatedRefs(rec).map((x) => byId.get(x.id)), ...relatedOf(live, id).map((x) => byId.get(x.id))];
  const at = rec?.recorded_at ?? '';
  const far = (r) => Math.abs(Date.parse(r.recorded_at ?? '') - Date.parse(at)) || 0;
  const out = [];
  for (const r of [...thread.filter((r) => r.id !== id).sort((a, b) => far(a) - far(b)), ...related]) {
    if (r && r.id !== id && !out.includes(r) && out.length < MAX_LINKED) out.push(r);
  }
  return out;
}

const WIDER = /\b(all|other|every|any|rest of)\s+(of\s+)?(my\s+|the\s+)?(notes?|recordings?|memos?)\b|\b(everywhere|anywhere|elsewhere|globally|whole library|in the library)\b|\b(check|search|look)\s+(all|everything|everywhere|through)\b|כל ה(פתקים|הקלטות|הערות|הפתקים)|בכל ה|(פתקים|הקלטות|הערות) אחרות?|(פתק|הקלטה|הערה) אחרת?|תחפש|תבדוק בכל|בשאר/iu;
export function asksWider(text, messages = []) {
  if (WIDER.test(String(text ?? ''))) return true;
  const last = [...messages].reverse().find((m) => m.role === 'assistant');
  return Boolean(last) && last.found === false && !last.kind;
}

async function noteContext(thread, text, includeTranscripts, { wide = false } = {}) {
  const rec = await getRecording(thread.focus);
  if (!rec) return { error: 'That recording is gone - start a new chat.' };
  if (rec.transcript_only) return { error: TRANSCRIPT_ONLY_LEFT_OUT };
  const [actions, transcript] = await Promise.all([actionsFor(rec.id), includeTranscripts ? transcriptFor(rec.id) : null]);
  const one = recordingForAI(rec, { actions, transcript, includeTranscripts });
  if (!one.summary && !one.transcript) return { error: 'There is nothing in this recording to ask about yet - wait for the transcript.' };
  try {
    return await widerContext(thread, text, includeTranscripts, rec, one, wide);
  } catch (err) {
    console.warn('[ask] linked notes left out:', err?.message ?? err);
    return { recordings: [one], wide: false };
  }
}

async function widerContext(thread, text, includeTranscripts, rec, one, wide = false) {
  const [everything, allActions, transcripts] = await Promise.all([listRecordings(), listActions(), includeTranscripts ? listTranscripts() : []]);
  const linked = linkedTo(everything, rec.id);
  const tById = new Map(transcripts.map((t) => [t.recording_id, t]));
  const near = linked.map((r) => recordingForAI(r, { actions: allActions, transcript: tById.get(r.id), includeTranscripts }));
  if (!wide && !asksWider(text, thread.messages)) return { recordings: [one, ...near], wide: false };
  const recordings = everything.filter((r) => !r.transcript_only);
  const asked = thread.messages.filter((m) => m.role === 'user').slice(-2).map((m) => m.text);
  const query = [text, ...asked, rec.title ?? ''].join(' ');
  const picked = pickContext(query, { recordings, actions: allActions, transcripts }, { includeTranscripts, first: [rec.id, ...linked.map((r) => r.id)], today: localDate() });
  const rest = picked.filter((r) => r.id !== rec.id && !linked.some((l) => l.id === r.id));
  const sent = [one, ...near, ...rest];
  return { recordings: sent, map: mapOf(recordings, allActions, sent), wide: true };
}

async function contextFor(thread, text, includeTranscripts, opts = {}) {
  if (thread.focus) return noteContext(thread, text, includeTranscripts, opts);
  const [everything, allActions, transcripts, tags] = await Promise.all([listRecordings(), listActions(), listTranscripts(), thread.tag ? listFolders() : []]);
  const live = new Set(tags.map((t) => t.id));
  const all = thread.tag ? everything.filter((r) => inTag(r.folder_id, thread.tag, live)) : everything;
  const ids = new Set(all.map((r) => r.id));
  const actions = thread.tag ? allActions.filter((a) => ids.has(a.recording_id)) : allActions;
  const recordings = all.filter((r) => !r.transcript_only);
  if (thread.tag && !all.length) return { error: 'No notes have this tag yet - start a new chat to ask about all of them.' };
  if (!recordings.length) return { error: all.length ? TRANSCRIPT_ONLY_LEFT_OUT : 'There are no recordings to ask about yet.' };
  const first = [...new Set(thread.messages.filter((m) => m.role === 'assistant').reverse().flatMap((m) => m.sources ?? []))].slice(0, 6);
  const picked = pickContext(text, { recordings, actions, transcripts }, { includeTranscripts, first, today: localDate() });
  return { recordings: picked, map: mapOf(recordings, actions, picked) };
}

const MAP_NOTES = 300;
const OPEN = new Set(['open', 'in_progress']);
export const BY_HAND = 'by-hand';
export function mapOf(recordings, actions, picked) {
  const sent = new Set(picked.map((r) => r.id));
  const open = new Map();
  for (const a of actions) {
    if (!OPEN.has(a.status)) continue;
    const at = a.recording_id || BY_HAND;
    open.set(at, [...(open.get(at) ?? []), { id: a.id, label: a.label, status: a.status, due_date: a.due_date ?? null, ...(repeatsEvery(a) ? { repeats: repeatsEvery(a) } : {}) }]);
  }
  const byHand = open.get(BY_HAND)?.length ? [{ id: BY_HAND, title: 'Tasks added by hand (no note)', date: null, tasks: open.get(BY_HAND) }] : [];
  return [...byHand, ...recordings.filter((r) => !sent.has(r.id))
    .sort((a, b) => (a.recorded_at < b.recorded_at ? 1 : -1))
    .slice(0, MAP_NOTES)
    .map((r) => ({ id: r.id, title: r.title ?? '', date: r.local_date ?? null, tasks: open.get(r.id) ?? [] }))];
}

export async function sendChat(text, { includeTranscripts = true, note = null } = {}) {
  if (!engine) return { ok: false, error: 'Asking needs the AI engine (the bridge is off).' };
  const q = String(text ?? '').trim();
  if (!q) return { ok: false, error: 'Type a question first.' };
  const thread = getThread();
  const about = note ?? thread.focus ?? null;
  const view = { ...thread, focus: about };
  let ctx;
  try {
    ctx = await contextFor(view, q, includeTranscripts, { wide: Boolean(about) });
  } catch (err) {
    return { ok: false, error: `Could not read your notes: ${err?.message ?? err}` };
  }
  if (ctx.error) return { ok: false, error: ctx.error };
  const history = thread.messages.slice(-HISTORY).map((m) => ({
    role: m.role, text: m.text,
    ...(m.draft ? { draft: m.draft } : {}),
    ...(m.changes?.length ? { changes: m.changes.map(({ label, due_date, remove_date, status, applied }) => ({ label, due_date, remove_date, status, applied: Boolean(applied) })) } : {}),
    ...(m.updates?.length ? { updates: m.updates.map(({ title, text, applied }) => ({ title, text, applied: Boolean(applied) })) } : {}),
    ...(m.newTasks?.length ? { newTasks: m.newTasks.map(({ title, label, due_date, due_time, applied }) => ({ title, label, due_date, due_time, applied: Boolean(applied) })) } : {}),
  }));
  let out;
  const notes = canSaveNotes() && !about;
  const ask = (c) => engine.chat(withMemory({ messages: [...history, { role: 'user', text: q }], today: localDate(), recordings: c.recordings, ...(c.map?.length ? { map: c.map } : {}), focus: Boolean(about), ...(about && c.wide ? { wide: true } : {}), ...(notes ? { notes: true } : {}) }), { timeoutMs: ASK_TIMEOUT_MS });
  try {
    out = await ask(ctx);
    const more = mapOnly(out, ctx);
    if (more.length && !suggests(out)) {
      try {
        const extra = await notesInFull(more, includeTranscripts);
        if (extra.length) {
          const ids = new Set(extra.map((r) => r.id));
          const again = { ...ctx, recordings: [...ctx.recordings, ...extra], map: (ctx.map ?? []).filter((n) => !ids.has(n.id)) };
          out = await ask(again);
          ctx = again;
        }
      } catch (err) {
        if (err?.code === ASK_LIMIT_CODE) throw err;
      }
    }
  } catch (err) {
    if (err.code === ASK_LIMIT_CODE) return { ok: false, error: err.message, limit: true };
    return { ok: false, error: `Could not answer: ${err.message}` };
  }
  const kind = !about && canSaveNotes() && ['update', 'both'].includes(out?.kind) ? out.kind : 'question';
  countQuestion();
  noteQuestions(out);
  const known = [...ctx.recordings, ...(ctx.map ?? [])];
  const sent = new Set(known.map((r) => r.id));
  const at = new Date().toISOString();
  const reply = {
    role: 'assistant',
    text: String(out?.answer ?? '').trim() || 'No answer.',
    found: out?.found === true,
    sources: (Array.isArray(out?.sources) ? out.sources : []).filter((id) => sent.has(id)),
    draft: cleanDraft(out?.draft),
    changes: cleanChanges(out?.changes, known),
    updates: cleanUpdates(out?.updates, known),
    newTasks: cleanNewTasks(out?.newTasks, known),
    considered: ctx.recordings.length,
    at,
  };
  if (kind !== 'question') await fileFromReply(reply, kind, String(out?.noteText ?? '').trim() || q, thread);
  if (getThread().id !== thread.id) return { ok: true, reply, dropped: true };
  thread.messages.push({ role: 'user', text: q, at, ...(note ? { note, noteTitle: String(ctx.recordings?.[0]?.title ?? '') } : {}) }, reply);
  save(thread);
  return { ok: true, reply };
}

export const MORE_IN_FULL = 3;
export function mapOnly(out, ctx) {
  const full = new Set((ctx.recordings ?? []).map((r) => r.id));
  const brief = new Set((ctx.map ?? []).map((n) => n.id));
  return [...new Set(Array.isArray(out?.sources) ? out.sources : [])].filter((id) => brief.has(id) && !full.has(id)).slice(0, MORE_IN_FULL);
}
async function notesInFull(ids, includeTranscripts) {
  const recs = (await Promise.all(ids.map((id) => getRecording(id)))).filter((r) => r && !r.transcript_only);
  return Promise.all(recs.map(async (r) => recordingForAI(r, { actions: await actionsFor(r.id), transcript: includeTranscripts ? await transcriptFor(r.id) : null, includeTranscripts })));
}

const suggests = (out) => Boolean(out?.draft) || ['changes', 'updates', 'newTasks'].some((k) => Array.isArray(out?.[k]) && out[k].length > 0);

async function fileFromReply(reply, kind, text, thread) {
  reply.kind = kind;
  reply.changes = [];
  reply.updates = [];
  reply.newTasks = [];
  if (autoSavesNotes()) {
    const res = await saver.save(text, { from: 'ask', tag: tagOf(thread) });
    if (res.ok) reply.note = { id: res.rec.id, text, by: 'auto' };
    else reply.noteError = res.error ?? 'Could not save it as a note.';
    if (kind === 'update') { reply.text = res.ok ? SAVED_LINE : `Not saved: ${reply.noteError}`; reply.sources = []; reply.found = false; }
  } else {
    reply.offer = { text };
    if (kind === 'update') { reply.text = OFFER_LINE; reply.sources = []; reply.found = false; }
  }
}

export async function saveMessageAsNote(text) {
  if (!saver) return { ok: false, error: 'Notes can\'t be saved here.' };
  const q = String(text ?? '').trim();
  if (!q) return { ok: false, error: 'Type something first.' };
  const thread = getThread();
  const res = await saver.save(q, { from: 'ask', tag: thread.focus ? null : tagOf(thread) });
  if (!res.ok) return { ok: false, error: res.error ?? 'Could not save it as a note.' };
  const at = new Date().toISOString();
  const reply = { role: 'assistant', text: SAVED_LINE, kind: 'update', note: { id: res.rec.id, text: q, by: 'you' }, found: false, sources: [], at };
  const now = getThread();
  if (now.id === thread.id) {
    now.messages.push({ role: 'user', text: q, at }, reply);
    save(now);
  }
  return { ok: true, reply };
}

export async function applyOffer(m) {
  const thread = getThread();
  const msg = thread.messages[m];
  if (!msg?.offer) return { ok: false, error: 'That suggestion is gone.' };
  if (msg.note) return { ok: true, note: msg.note };
  if (!saver) return { ok: false, error: 'Notes can\'t be saved here.' };
  const res = await saver.save(msg.offer.text, { from: 'ask', tag: tagOf(thread) });
  if (!res.ok) return { ok: false, error: res.error ?? 'Could not save it as a note.' };
  const note = { id: res.rec.id, text: msg.offer.text, by: 'you' };
  const now = getThread();
  if (now.id === thread.id && now.messages[m]) {
    now.messages[m].note = note;
    if (now.messages[m].text === OFFER_LINE) now.messages[m].text = SAVED_LINE;
    save(now);
  }
  return { ok: true, note };
}

export async function undoSavedNote(m) {
  const thread = getThread();
  const note = thread.messages[m]?.note;
  if (!note) return { ok: false, error: 'That note is gone.' };
  if (note.undone) return { ok: true };
  const res = await saver?.undo(note.id);
  if (!res?.ok) return { ok: false, error: res?.error ?? 'Could not undo it - try again.' };
  const now = getThread();
  if (now.id === thread.id && now.messages[m]?.note) {
    now.messages[m].note = { ...now.messages[m].note, undone: true };
    save(now);
  }
  return { ok: true, kept: res.kept ?? 0 };
}

export async function closeFromCard(recId, proposalId) {
  return applyProposal(recId, proposalId);
}

const PASS_WAIT_MS = 5 * 60_000;
export async function savedNotes(thread = getThread(), { now = Date.now() } = {}) {
  const ids = [...new Set(thread.messages.map((m) => m.note?.id).filter(Boolean))];
  const out = new Map();
  const passOn = getSettings().effectsOn === true && effectsAllowed();
  for (const id of ids) {
    const rec = await getRecording(id);
    if (!rec) { out.set(id, { gone: true }); continue; }
    const [tasks, requests] = await Promise.all([actionsFor(id), requestsFor(id).catch(() => [])]);
    out.set(id, noteCard(rec, tasks, requests, { passOn, now }));
  }
  return out;
}

export function noteCard(rec, tasks = [], requests = [], { passOn = false, now = Date.now() } = {}) {
  const fx = rec.effects ?? null;
  const fresh = now - (Date.parse(rec.recorded_at ?? '') || 0) < PASS_WAIT_MS;
  const stage = !rec.summary && !rec.transcript_only && fresh ? 'reading'
    : passOn && !rec.transcript_only && rec.summary && (!fx || fx.state === 'checking') && fresh ? 'connecting' : 'done';
  const filing = fx?.filing ?? null;
  const follows = filing?.follows?.id && filing.state !== 'not_this' ? { id: filing.follows.id, title: filing.follows.title ?? '' } : null;
  const closed = [];
  const waiting = [];
  for (const p of fx?.proposals ?? []) {
    const shut = new Set(p.closed ?? []);
    const gone = new Set(p.dismissed ?? []);
    for (const t of p.tasks ?? []) {
      if (shut.has(t.id)) closed.push({ id: t.id, label: t.label, status: p.status });
      else if (p.state === 'waiting' && !gone.has(t.id)) waiting.push({ id: t.id, label: t.label, proposal: p.id });
    }
  }
  const learned = (fx?.learned ?? []).filter((x) => x.state === 'added').map((x) => x.text ?? x.fact).filter(Boolean);
  const request = requests.filter((r) => r.state !== 'cancelled').at(-1) ?? null;
  return {
    id: rec.id,
    title: rec.title ?? '',
    stage,
    tasks: tasks.filter((a) => a.status !== 'cancelled').map((a) => ({ id: a.id, label: a.label, due_date: a.due_date ?? null, status: a.status })),
    follows,
    closed,
    waiting,
    learned,
    claude: request ? { state: request.state, answer: typeof request.result?.body === 'string' ? request.result.body : null } : null,
  };
}

const ASK_ONCE_TIMEOUT_MS = 130_000;
export const ASK_TIMEOUT_MS = ASK_ONCE_TIMEOUT_MS;
export async function askOnce(text, { includeTranscripts = true } = {}) {
  if (!engine) return { ok: false, error: 'Asking needs the AI engine.' };
  const q = String(text ?? '').trim();
  if (!q) return { ok: false, error: 'Type a question first.' };
  const ctx = await contextFor({ focus: null, messages: [] }, q, includeTranscripts);
  if (ctx.error) return { ok: false, error: ctx.error };
  let out;
  try {
    out = await engine.chat(withMemory({ messages: [{ role: 'user', text: q }], today: localDate(), recordings: ctx.recordings, ...(ctx.map?.length ? { map: ctx.map } : {}), focus: false }), { timeoutMs: ASK_ONCE_TIMEOUT_MS });
  } catch (err) {
    if (err.code === ASK_LIMIT_CODE) return { ok: false, error: err.message, limit: true };
    if (notNow(err)) return { ok: false, error: err.message, later: true };
    return { ok: false, error: `Could not answer: ${err.message}` };
  }
  countQuestion();
  noteQuestions(out);
  const sent = new Set([...ctx.recordings, ...(ctx.map ?? [])].map((r) => r.id));
  return {
    ok: true,
    answer: String(out?.answer ?? '').trim() || 'No answer.',
    found: out?.found === true,
    sources: (Array.isArray(out?.sources) ? out.sources : []).filter((id) => sent.has(id)),
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CHANGE_STATUSES = ['open', 'done', 'cancelled'];

function cleanChanges(raw, recordings) {
  const tasks = new Map(recordings.flatMap((r) => r.tasks ?? []).map((t) => [t.id, t]));
  return (Array.isArray(raw) ? raw : []).flatMap((c) => {
    const t = tasks.get(c?.id);
    if (!t) return [];
    const due = DATE.test(c.due_date ?? '') && c.due_date !== t.due_date ? c.due_date : null;
    const removeDate = c.remove_date === true && !due && t.due_date != null;
    const status = CHANGE_STATUSES.includes(c.status) && c.status !== t.status ? c.status : 'same';
    if (!due && !removeDate && status === 'same') return [];
    return [{ id: t.id, label: t.label, from_due: t.due_date ?? null, due_date: due, remove_date: removeDate, status, applied: false, ...(t.repeats ? { repeats: t.repeats } : {}) }];
  });
}

function cleanUpdates(raw, recordings) {
  const byId = new Map(recordings.map((r) => [r.id, r]));
  const seen = new Set();
  return (Array.isArray(raw) ? raw : []).flatMap((u) => {
    const rec = byId.get(u?.id);
    const text = String(u?.text ?? '').trim();
    if (!rec || !text || seen.has(rec.id)) return [];
    seen.add(rec.id);
    return [{ id: rec.id, title: rec.title, text, applied: false }];
  }).slice(0, 3);
}

function cleanNewTasks(raw, recordings) {
  const byId = new Map(recordings.map((r) => [r.id, r]));
  const seen = new Set();
  return (Array.isArray(raw) ? raw : []).flatMap((t) => {
    const rec = byId.get(t?.id);
    const label = String(t?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!rec || !label) return [];
    const key = `${rec.id}|${label.toLocaleLowerCase()}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const due = DATE.test(t.due_date ?? '') ? t.due_date : null;
    return [{ id: rec.id, title: rec.title, label, due_date: due, due_time: due && validTime(t.due_time) ? t.due_time : null, applied: false }];
  }).slice(0, 3);
}

export async function applyNewTask(m, n) {
  const thread = getThread();
  const task = thread.messages[m]?.newTasks?.[n];
  if (!task) return { ok: false, error: 'That suggestion is gone.' };
  if (task.applied) return { ok: true, task };
  if (!(await getRecording(task.id))) return { ok: false, error: 'That note is gone.' };
  const res = await addAction(task.id, { label: task.label, due_date: task.due_date, due_time: task.due_time, origin: 'chat' }, { reason: 'added from Ask' });
  if (!res.ok) return { ok: false, error: res.error ?? 'Could not add the task - try again.' };
  const now = getThread();
  if (now.id === thread.id && now.messages[m]?.newTasks?.[n]) {
    now.messages[m].newTasks[n].applied = true;
    save(now);
  }
  return { ok: true, task: { ...task, applied: true } };
}

export async function applyUpdate(m, u) {
  const thread = getThread();
  const update = thread.messages[m]?.updates?.[u];
  if (!update) return { ok: false, error: 'That suggestion is gone.' };
  if (update.applied) return { ok: true, update };
  const res = await addNoteUpdate(update.id, update.text, { by: 'ask' });
  if (!res.ok) return res;
  const now = getThread();
  if (now.id === thread.id && now.messages[m]?.updates?.[u]) {
    now.messages[m].updates[u].applied = true;
    save(now);
  }
  return { ok: true, update: { ...update, applied: true } };
}

export async function applyChange(m, c) {
  const thread = getThread();
  const change = thread.messages[m]?.changes?.[c];
  if (!change) return { ok: false, error: 'That suggestion is gone.' };
  if (change.applied) return { ok: true, change };
  let task = await getAction(change.id);
  if (!task) return { ok: false, error: 'That task is gone.' };
  if (change.due_date || change.remove_date) {
    const res = await setActionDue(task, change.due_date ?? null);
    if (!res.ok) return { ok: false, error: res.error ?? 'The task changed meanwhile - try again.' };
    task = await getAction(change.id);
  }
  if (change.status !== 'same' && task.status !== change.status) {
    const res = await setActionStatus(task, change.status);
    if (!res.ok) return { ok: false, error: 'The task changed meanwhile - try again.' };
  }
  const now = getThread();
  if (now.id === thread.id && now.messages[m]?.changes?.[c]) {
    now.messages[m].changes[c].applied = true;
    save(now);
  }
  return { ok: true, change: { ...change, applied: true } };
}
