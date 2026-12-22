import { feedItems, FEED_DAYS } from './mullo-ai-feed.js';
import { DRAFT_KIND, draftOf } from './one-tap.js';
import { describeRepeat } from './repeat.js';
import { withoutReplyCards } from './claude-question.js';
import { localDate, addDays } from '../core/dates.js';

const OPEN = new Set(['open', 'in_progress']);
const DAY_MS = 24 * 3600e3;
export const ANSWER_DAYS = 2;

const ms = (s) => Date.parse(s ?? '') || 0;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function daysAgo(at, today) {
  const day = localDate(new Date(ms(at)));
  if (day >= today) return 'today';
  if (day === addDays(today, -1)) return 'yesterday';
  const n = Math.round((Date.parse(`${today}T12:00:00`) - Date.parse(`${day}T12:00:00`)) / DAY_MS);
  return `${n} days ago`;
}

export function fromNote(rec, today) {
  const at = rec?.created_at ?? null;
  if (!ms(at)) return null;
  const d = new Date(ms(at));
  const day = localDate(d);
  if (day === today) return `From ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} note`;
  if (day === addDays(today, -1)) return 'From yesterday';
  return `From ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

export function dueWords(due, today) {
  if (!due) return null;
  if (due === today) return 'due today';
  if (due < today) return 'overdue';
  return null;
}

const join = (...parts) => parts.filter(Boolean).join(' · ');
const capital = (s) => (s ? s[0].toLocaleUpperCase() + s.slice(1) : s);

export function isHidden(hidden, key, today) {
  const v = hidden?.[key];
  if (!v) return false;
  return v === '*' || v > today;
}

export function wrapupItems({ recordings = [], actions = [], requests = [], hidden = {}, now = Date.now(), keepLater = false } = {}) {
  const today = localDate(new Date(now));
  const recs = new Map(recordings.map((r) => [r.id, withoutReplyCards(r)]));
  const tasks = new Map(actions.map((a) => [a.id, a]));
  const from = now - FEED_DAYS * DAY_MS;
  const items = [];

  for (const a of actions) {
    if (!OPEN.has(a.status) || !DRAFT_KIND[a.type]) continue;
    const d = draftOf(a);
    if (!d) continue;
    const shared = a.payload?.draft?.shared_at ?? null;
    const due = a.due_date ?? null;
    const at = d.made_at ?? a.created_at;
    if (!(due && due <= today) && ms(at) < from && !shared) continue;
    if (shared) {
      items.push({ key: `s:${a.id}`, kind: 'sent', title: a.label, why: `Shared ${daysAgo(shared, today)}`, button: 'Sent', act: 'sent', recId: a.recording_id ?? null, taskId: a.id, due, at: shared });
    } else {
      items.push({ key: `d:${a.id}`, kind: 'draft', title: a.label, why: join('Draft', dueWords(due, today)), button: 'Review', act: 'review', recId: a.recording_id ?? null, taskId: a.id, due, at });
    }
  }

  for (const f of feedItems(recordings, { now })) {
    const rec = recs.get(f.recId);
    if (f.kind === 'waiting') {
      const p = rec?.effects?.proposals?.find((x) => `w:${rec.id}:${x.id}` === f.key);
      if (!p) continue;
      for (const t of p.tasks ?? []) {
        if ((p.closed ?? []).includes(t.id) || (p.dismissed ?? []).includes(t.id)) continue;
        const task = tasks.get(t.id);
        if (task && !OPEN.has(task.status)) continue;
        const due = task?.due_date ?? null;
        const cancel = p.status === 'cancelled';
        items.push({
          key: `u:${rec.id}:${p.id}:${t.id}`, kind: 'update', title: `${t.label ?? task?.label ?? 'A to-do'}?`,
          why: cancel ? 'Called off?' : dueWords(due, today) ? capital(dueWords(due, today)) : fromNote(rec, today),
          button: cancel ? 'Cancel it' : 'Done', act: 'close', recId: rec.id, proposalId: p.id, taskId: t.id, due, at: f.at,
        });
      }
    } else if (f.kind === 'repeat') {
      const x = rec?.effects?.repeats?.find((r) => `r:${rec.id}:${r.id}` === f.key);
      if (!x) continue;
      items.push({
        key: f.key, kind: 'repeat', title: x.label || 'A to-do',
        why: `Repeat ${describeRepeat(x.repeat).split(' · ')[0].toLocaleLowerCase()}?`,
        button: 'Yes', act: 'repeat', recId: rec.id, repeatId: x.id, taskId: x.task_id ?? null, due: null, at: f.at,
      });
    } else if (f.kind === 'answered' && ms(f.at) >= now - ANSWER_DAYS * DAY_MS) {
      items.push({ key: f.key, kind: 'answer', title: f.q, why: `Mullo AI answered ${daysAgo(f.at, today)}`, button: 'Read', act: 'read', recId: f.recId, due: null, at: f.at });
    }
  }

  for (const r of requests) {
    if (r.state !== 'done' || !r.result?.body || r.result_dismissed) continue;
    const at = r.done_at ?? r.updated_at;
    if (ms(at) < now - ANSWER_DAYS * DAY_MS) continue;
    const rec = recs.get(r.recording_id);
    items.push({ key: `c:${r.id}`, kind: 'claude', title: rec?.title || 'Your request', why: `Claude answered ${daysAgo(at, today)}`, button: 'Read', act: 'read', recId: r.recording_id ?? null, requestId: r.id, due: null, at });
  }

  const newest = new Map();
  for (const i of items) if (i.kind === 'update' && i.taskId && !(ms(newest.get(i.taskId)?.at) > ms(i.at))) newest.set(i.taskId, i);
  const seen = new Set();
  const out = [];
  for (const i of items) {
    if (i.kind === 'update' && i.taskId && newest.get(i.taskId) !== i) continue;
    if (seen.has(i.key)) continue;
    seen.add(i.key);
    const v = hidden?.[i.key];
    if (v === '*') continue;
    if (v && v > today) { if (keepLater) out.push({ ...i, later: v }); continue; }
    out.push(i);
  }
  return out.sort(byUrgency(today));
}

export function byUrgency(today) {
  const urgent = (i) => Boolean(i.due && i.due <= today);
  return (a, b) => (urgent(b) - urgent(a)) || (urgent(a) && urgent(b) ? a.due.localeCompare(b.due) : 0) || ms(a.at) - ms(b.at) || a.key.localeCompare(b.key);
}

export function countsLine(items) {
  const n = (...kinds) => items.filter((i) => kinds.includes(i.kind)).length;
  const drafts = n('draft', 'sent');
  const parts = [
    drafts ? plural(drafts, 'draft', 'drafts') : null,
    n('update') ? plural(n('update'), 'update', 'updates') : null,
    n('repeat') ? plural(n('repeat'), 'repeat', 'repeats') : null,
    n('claude') ? plural(n('claude'), 'Claude answer', 'Claude answers') : null,
    n('answer') ? plural(n('answer'), 'answer', 'answers') : null,
  ].filter(Boolean);
  return parts.join(' · ');
}

export const waitingLine = (items) => (items.length ? `${items.length} waiting for you` : null);

export function doneToday(actions, now = Date.now()) {
  const today = localDate(new Date(now));
  const done = actions.filter((a) => a.status === 'done' && a.completed_at && localDate(new Date(ms(a.completed_at))) === today);
  const sent = done.filter((a) => DRAFT_KIND[a.type] && a.payload?.draft?.shared_at).length;
  return { closed: done.length, sent };
}
export function doneLine({ closed, sent }) {
  if (!closed && !sent) return null;
  return `Done today: ${join(closed ? plural(closed, 'to-do closed', 'to-dos closed') : null, sent ? plural(sent, 'draft sent', 'drafts sent') : null)}`;
}

export function hide(hidden, keys, value, today) {
  const out = {};
  for (const [k, v] of Object.entries(hidden ?? {})) if (v === '*' || v > today) out[k] = v;
  for (const k of keys) out[k] = value;
  const entries = Object.entries(out);
  return Object.fromEntries(entries.slice(Math.max(0, entries.length - 500)));
}

export const EVENING_MAX = 100;
export function eveningItems(items) {
  return items.slice(0, EVENING_MAX).map((i) => ({
    kind: i.kind === 'sent' ? 'draft' : i.kind,
    ...(i.taskId ? { task: i.taskId } : {}),
    ...(i.later ? { from: i.later } : {}),
  }));
}

export function closedToday(recordings, now = Date.now()) {
  const today = localDate(new Date(now));
  const out = [];
  for (const r of (recordings ?? []).map(withoutReplyCards)) {
    for (const p of r.effects?.proposals ?? []) {
      if (p.state !== 'closed_auto') continue;
      const at = p.closed_at ?? p.auto_at ?? r.effects?.at ?? null;
      if (!ms(at) || localDate(new Date(ms(at))) !== today) continue;
      const labels = (p.tasks ?? []).filter((t) => !p.closed?.length || p.closed.includes(t.id)).map((t) => t.label).filter(Boolean);
      if (labels.length) out.push({ recId: r.id, proposalId: p.id, labels, title: r.title ?? '', at });
    }
  }
  return out.sort((a, b) => ms(b.at) - ms(a.at));
}
