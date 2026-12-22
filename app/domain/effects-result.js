import { newId } from '../core/ids.js';
import { cleanRepeat } from './repeat.js';
import { questionKey } from './mullo-ai-feed.js';

export const filingAnswered = (f) => Boolean((f?.state && f.state !== 'waiting') || (f?.also?.state && f.also.state !== 'waiting'));

export const maybeAnswered = (effects) => Boolean(effects?.maybe?.state && effects.maybe.state !== 'waiting');
export function filingOf(picked, out, before = null) {
  if (filingAnswered(before)) return before;
  if (!picked) return before ?? null;
  const follows = out?.follows?.id ? { id: out.follows.id, title: out.follows.title ?? '', date: out.follows.date ?? null, said: out.follows.said ?? '' } : null;
  const kind = picked.kind === 'request' && picked.request ? 'request'
    : follows ? (out.follows.partial === true ? 'related' : 'follow_up') : 'note';
  const a = kind === 'related' && out.follows.also?.id ? out.follows.also : null;
  return {
    kind, follows, state: 'waiting',
    ...(a ? { also: { id: a.id, title: a.title ?? '', date: a.date ?? null, said: a.said ?? '', state: 'waiting' } } : {}),
    ...(kind === 'request' && picked.thread ? { thread: true } : {}),
    ...(kind === 'request' ? { request: { instruction: picked.request.instruction, said: picked.request.said, ...(picked.request.whole ? { whole: picked.request.whole } : {}), ...(picked.request.long ? { long: true } : {}) },
      notes: (picked.candidates ?? []).map((c) => ({ id: c.id, title: c.title ?? '', date: c.date ?? null })) } : {}),
  };
}

export const REQUEST_RUNNER = 'send';
export const MAX_WHOLE = 1000;
export const asksClaude = () => false;
export const autoRequestOf = () => null;
export const withWholeWords = (picked) => picked;
export const followUpText = (text) => String(text ?? '').trim();
export const requestWords = (instruction) => String(instruction ?? '');
export const requestEchoes = () => [];

const low = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
export function repeatsOf(raw, mine, before = []) {
  const kept = (before ?? []).filter((x) => x.state !== 'waiting');
  const out = [...kept];
  for (const r of Array.isArray(raw) ? raw : []) {
    const task = mine.find((a) => a.id === r?.id) ?? mine.find((a) => low(a.label) === low(r?.label));
    if (!task || !task.due_date || task.repeat || out.some((x) => x.task_id === task.id)) continue;
    const repeat = cleanRepeat(r?.repeat, task.due_date);
    if (!repeat) continue;
    out.push({ id: newId(), task_id: task.id, label: task.label, repeat, said: String(r?.said ?? ''), state: 'waiting' });
  }
  return out;
}

export function passCards({ before = null, picked = null, out, tasks = [], mine = [], at, tries = 0 }) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const kept = (before?.proposals ?? []).filter((p) => p.state !== 'waiting' || p.closed?.length);
  const handled = new Set(kept.flatMap((p) => p.tasks.map((t) => t.id)));
  const fresh = (out?.closures ?? []).map((c) => ({
    id: newId(), said: String(c.said ?? ''), status: c.status === 'cancelled' ? 'cancelled' : 'done',
    sure: c.sure === true, why: c.why ?? null, state: 'waiting',
    tasks: (c.tasks ?? []).map((t) => byId.get(t.id)).filter((t) => t && !handled.has(t.id))
      .map(({ id: tid, label, note_id, note_title, note_date, repeats }) => ({ id: tid, label, note_id, note_title, note_date, ...(repeats ? { repeats } : {}) })),
  })).filter((p) => p.tasks.length);
  const proposals = [...kept, ...fresh];
  const filing = filingOf(picked, out, before?.filing);
  const forClaude = filing?.kind === 'request' && (filing.thread === true || asksClaude(filing.request));
  const questions = forClaude ? [] : (out?.questions ?? []).map((q) => String(q?.text ?? '').trim()).filter(Boolean);
  const answered = (before?.learned ?? []).filter((x) => x.state !== 'waiting');
  const sameAs = (x, e) => (x.op ?? 'add') === e.op && (x.line ?? null) === (e.line ?? null) && String(x.text ?? x.fact ?? '').toLocaleLowerCase() === String(e.text ?? '').toLocaleLowerCase();
  const edits = Array.isArray(out?.memory_edits) ? out.memory_edits.filter((e) => ['add', 'change', 'remove'].includes(e?.op))
    : (out?.remember ?? []).filter((r) => r?.fact).map((r) => ({ op: 'add', section: null, line: null, before: null, text: String(r.fact), said: r.said, by: 'mullo', legacy: true }));
  const learned = [...answered, ...edits.filter((e) => !answered.some((x) => sameAs(x, e))).map((e) => ({
    id: newId(), op: e.op, section: e.section ?? null, line: e.line ?? null, before: e.before ?? null, text: e.text ?? null,
    fact: String(e.text ?? e.before ?? ''), said: String(e.said ?? ''), by: e.by === 'claude' ? 'claude' : 'mullo',
    ...(e.suggest ? { suggest: true } : {}), state: 'waiting',
  }))];
  const repeats = repeatsOf(out?.repeats, mine, before?.repeats);
  const partials = partialsOf(out?.partials, before?.partials);
  const oldNames = before?.names ?? [];
  const linked = filing?.state !== 'not_this' && (filing?.kind === 'follow_up' || filing?.kind === 'request') && filing.follows?.id;
  const names = [...oldNames, ...(linked && Array.isArray(out?.names) ? out.names : [])
    .filter((x) => x?.from && x.to && !oldNames.some((o) => o.from === x.from)).slice(0, 3)
    .map((x) => ({ from: String(x.from), to: String(x.to).slice(0, 120), state: 'waiting' }))];
  const m = out?.maybe;
  const maybe = maybeAnswered(before) ? before.maybe
    : m?.id && filing?.kind === 'note' ? { id: m.id, title: m.title ?? '', date: m.date ?? null, said: m.said ?? '', state: 'waiting' } : null;
  const effects = {
    maybe,
    state: 'done', at, tries, why: null, proposals,
    ...(filing ? { filing } : {}), ...(learned.length ? { learned } : {}), ...(repeats.length ? { repeats } : {}),
    ...(partials.length ? { partials } : {}),
    ...(names.length ? { names } : {}),
  };
  return { effects, fresh, learned, questions };
}

export function answerCards({ before = null, out, tasks = [], at, from, requestId, since = null }) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const onCards = new Set((before?.proposals ?? []).flatMap((p) => p.tasks.map((t) => t.id)));
  const fresh = [];
  for (const c of out?.closures ?? []) {
    const picked = (c.tasks ?? []).map((t) => byId.get(t.id)).filter((t) => t && !onCards.has(t.id));
    if (!picked.length) continue;
    picked.forEach((t) => onCards.add(t.id));
    fresh.push({
      id: newId(), said: String(c.said ?? ''), status: c.status === 'cancelled' ? 'cancelled' : 'done',
      sure: c.sure === true, why: c.why ?? null, state: 'waiting', from, request_id: requestId, at, ...(since ? { since } : {}),
      tasks: picked.map(({ id: tid, label, note_id, note_title, note_date, repeats }) => ({ id: tid, label, note_id, note_title, note_date, ...(repeats ? { repeats } : {}) })),
    });
  }
  const had = before?.learned ?? [];
  const same = (x, e) => (x.op ?? 'add') === e.op && (x.line ?? null) === (e.line ?? null) && String(x.text ?? x.fact ?? '').toLocaleLowerCase() === String(e.text ?? '').toLocaleLowerCase();
  const learned = (Array.isArray(out?.memory_edits) ? out.memory_edits : []).filter((e) => ['add', 'change', 'remove'].includes(e?.op) && !had.some((x) => same(x, e)))
    .map((e) => ({
      id: newId(), op: e.op, section: e.section ?? null, line: e.line ?? null, before: e.before ?? null, text: e.text ?? null,
      fact: String(e.text ?? e.before ?? ''), said: String(e.said ?? ''), by: 'claude', request_id: requestId,
      ...(e.suggest ? { suggest: true } : {}), state: 'waiting',
    }));
  const effects = {
    ...(before ?? { state: 'done', at, tries: 0, why: null }),
    proposals: [...(before?.proposals ?? []), ...fresh],
    ...(had.length || learned.length ? { learned: [...had, ...learned] } : {}),
  };
  return { effects, fresh, learned };
}

const ms = (s) => Date.parse(s ?? '') || 0;
const OPEN_TASK = new Set(['open', 'in_progress']);

export const NAMED_REASON = 'Mullo AI: named from its thread';
export const nameTarget = (mine, x) => mine.find((a) => OPEN_TASK.has(a.status) && !a.edited && a.label === x.from) ?? null;

export function proposalTargets(p, taskIds = null) {
  const before = new Set(p?.closed ?? []);
  const notThis = new Set(p?.dismissed ?? []);
  const wanted = taskIds ? new Set(taskIds) : null;
  return (p?.tasks ?? []).filter((t) => !before.has(t.id) && !notThis.has(t.id) && (!wanted || wanted.has(t.id)));
}

export const closeSince = (rec, p, auto) => (auto ? ms(p?.since ?? rec?.recorded_at) : Math.max(ms(p?.from ? p.at : rec?.effects?.at), ms(p?.undone_at)));
export const mayClose = (task, since) => Boolean(task) && OPEN_TASK.has(task.status) && !(since && ms(task.updated_at) > since);

export const closeReason = (title) => `Mullo AI: answered in ${title}`;
export const answeredLine = (title, said) => `Answered in "${title}": ${said}`;

export function lineNotes(p, done) {
  const has = new Set((p?.undo?.lines ?? []).map((l) => l.note_id));
  return [...new Set(done.map((a) => a.recording_id).filter(Boolean))].filter((id) => !has.has(id));
}

export function closedProposal(p, { done, lines = [], batch, auto = false, taskIds = null, moved = new Map(), ended = [] }) {
  const notThis = new Set(p.dismissed ?? []);
  const prev = p.undo ?? { tasks: [], lines: [] };
  const undo = {
    tasks: [...prev.tasks, ...done.map((a) => ({
      id: a.id, status: a.status, batch,
      ...(moved.has(a.id) ? { due_date: a.due_date ?? null, next: moved.get(a.id) } : {}),
      ...(ended.includes(a.id) ? { end: true } : {}),
    }))],
    lines: [...prev.lines, ...lines],
  };
  const closed = [...(p.closed ?? []), ...done.map((a) => a.id)];
  const all = !taskIds || p.tasks.every((t) => closed.includes(t.id) || notThis.has(t.id));
  return { patch: { state: all ? (auto ? 'closed_auto' : 'closed') : 'waiting', batch, closed, undo }, all };
}

export const keptFact = (result, auto = false) => (result === 'full' ? { full: true } : { state: result === 'added' ? 'added' : 'known', auto, full: false });

export const editOf = (x) => ({ op: x.op ?? 'add', section: x.section ?? null, line: x.line ?? null, text: x.text ?? x.fact ?? null });
export function keptEdit(result, { auto = false, change = null } = {}) {
  if (result === 'full') return { full: true };
  if (['added', 'changed', 'removed'].includes(result)) return { state: 'added', done: result, auto, full: false, ...(change ? { change } : {}) };
  if (result === 'already') return { state: 'known', auto, full: false };
  if (result === 'yours') return {};
  return { state: 'no', why: result, auto };
}

export const withProposal = (effects, id, patch) => ({ ...effects, proposals: (effects?.proposals ?? []).map((p) => (p.id === id ? { ...p, ...patch } : p)) });
export const withFact = (effects, id, patch) => ({ ...effects, learned: (effects?.learned ?? []).map((l) => (l.id === id ? { ...l, ...patch } : l)) });

export function readPassResult(r) {
  if (r?.v !== 1 || !r.out || typeof r.out !== 'object' || !Array.isArray(r.tasks)) return null;
  const answers = (Array.isArray(r.answers) ? r.answers : [])
    .filter((a) => a && typeof a.q === 'string' && typeof a.a === 'string' && a.a.trim())
    .map((a) => ({ q: a.q, a: a.a, sources: (Array.isArray(a.sources) ? a.sources : []).filter((x) => typeof x === 'string') }));
  const update = Array.isArray(r.update) ? r.update.filter((x) => typeof x === 'string').slice(0, 200) : null;
  return { picked: r.picked && typeof r.picked === 'object' ? r.picked : null, out: r.out, tasks: r.tasks.filter((t) => t && typeof t.id === 'string'), answers, ...(update?.length ? { update } : {}) };
}

export function answersWith(existing, questions, ready = [], at) {
  const asked = new Set((existing ?? []).map((x) => questionKey(x.q)));
  const got = new Map((ready ?? []).map((a) => [questionKey(a.q), a]));
  const add = (questions ?? []).filter((q) => !asked.has(questionKey(q)) && asked.add(questionKey(q)))
    .map((q) => {
      const a = got.get(questionKey(q));
      return a ? { q, a: a.a, sources: a.sources, at, state: 'answered', answered_at: at, why: null }
        : { q, a: null, sources: [], at, state: 'waiting' };
    });
  return add.length ? [...(existing ?? []), ...add] : null;
}

export function closedDoneByNote(recordings, actions) {
  const done = new Set(actions.filter((a) => a.status === 'done').map((a) => a.id));
  const out = new Map();
  for (const r of recordings) {
    const ids = new Set((r.effects?.proposals ?? []).flatMap((p) => p.closed ?? []).filter((id) => done.has(id)));
    if (ids.size) out.set(r.id, ids.size);
  }
  return out;
}

export const SAFE_WATCH_ID = /^[A-Za-z0-9_-]{1,64}$/;
export function threadParentOf(threadParent, recordings) {
  if (typeof threadParent !== 'string' || !SAFE_WATCH_ID.test(threadParent)) return null;
  return (recordings ?? []).find((r) => ((r?.external_id === threadParent && r.source !== 'device') || r?.watch_alias === threadParent) && !r.deleted_at) ?? null;
}
export const watchIdOf = (r) => (r?.source === 'watch' ? r.external_id : r?.watch_alias) || null;
export const EVERY_REPLY = true;
export function replyToClaude({ answered = false, segments = [] } = {}, every = EVERY_REPLY) {
  const words = segments.map((s) => String(s?.text ?? '').trim()).filter(Boolean).join(' ');
  return Boolean(words) && ((every && answered) || asksClaude({ said: words }));
}
export const followedBy = (filing) => ((filing?.kind === 'follow_up' || filing?.kind === 'request') && filing.state !== 'not_this' ? filing.follows?.id ?? null : null);
export function topOf(id, follows) {
  const seen = new Set([id]);
  for (let at = id; ;) {
    const up = follows.get(at);
    if (!up) return at;
    if (seen.has(up)) return [...seen].sort()[0];
    seen.add(up);
    at = up;
  }
}
export function threadTops(recordings) {
  const here = new Set(recordings.map((r) => r.id));
  const follows = new Map(recordings.map((r) => [r.id, followedBy(r.effects?.filing)]).filter(([, up]) => here.has(up)));
  return (id) => topOf(id, follows);
}
export function priorOf(requests) {
  const list = [...(requests ?? [])].sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
  return list.filter((r) => r.result?.body).at(-1) ?? list.at(-1) ?? null;
}

export function threadPick(parent, { claude = false, segments = [] } = {}) {
  if (!parent?.id) return null;
  const candidate = { id: parent.id, title: parent.title ?? '', date: parent.local_date ?? null, said: '' };
  const words = segments.map((s) => String(s?.text ?? '').trim()).filter(Boolean).join(' ').slice(0, 2000);
  if (claude && words) return { kind: 'request', candidates: [candidate], request: { instruction: words, said: words.slice(0, 300) }, thread: true };
  return { kind: 'follow_up', candidates: [candidate], request: null, thread: true };
}
export function withThreadFollows(out, parent) {
  if (!parent?.id) return out;
  return { ...(out ?? {}), follows: { id: parent.id, title: parent.title ?? '', date: parent.local_date ?? null, said: '' } };
}

export function partialsOf(list, before = []) {
  const kept = (before ?? []).filter((x) => x.state !== 'waiting');
  const taken = new Set(kept.map((x) => x.task_id));
  const fresh = (Array.isArray(list) ? list : [])
    .filter((x) => x?.id && x.left && !taken.has(x.id))
    .slice(0, 3)
    .map((x) => ({ id: newId(), task_id: x.id, label: String(x.label ?? ''), left: String(x.left).slice(0, 160), said: String(x.said ?? ''), state: 'waiting' }));
  return [...kept, ...fresh];
}
