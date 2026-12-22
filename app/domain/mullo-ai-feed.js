import { withoutReplyCards } from './claude-question.js';

export const FEED_DAYS = 7;
const ms = (s) => Date.parse(s ?? '') || 0;

export const questionKey = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export const ASKING_STALE_MS = 10 * 60e3;
export const askingFresh = (x, now = Date.now()) => x?.state === 'asking' && now - ms(x.asking_at) <= ASKING_STALE_MS;

const SHOWN = new Set(['answered', 'waiting', 'asking']);
const rank = (x, now) => (x.state === 'answered' ? 2 : askingFresh(x, now) ? 1 : 0);
export function askedQuestions(answers, now = Date.now()) {
  const byKey = new Map();
  for (const x of answers ?? []) {
    if (!SHOWN.has(x?.state)) continue;
    const k = questionKey(x.q);
    const had = byKey.get(k);
    if (!had || rank(x, now) > rank(had, now)) byKey.set(k, x);
  }
  return [...byKey.values()];
}

export function feedItems(recordings, { now = Date.now(), dismissed = [] } = {}) {
  const gone = new Set(Array.isArray(dismissed) ? dismissed : []);
  const from = now - FEED_DAYS * 24 * 3600e3;
  const items = [];
  for (const r of (recordings ?? []).map(withoutReplyCards)) {
    const title = r.title ?? '';
    const at = r.effects?.at ?? null;
    for (const p of r.effects?.proposals ?? []) {
      const when = p.undone_at ?? at;
      if (p.state === 'waiting') {
        const left = (p.tasks ?? []).filter((t) => !(p.closed ?? []).includes(t.id) && !(p.dismissed ?? []).includes(t.id)).length;
        if (left) items.push({ key: `w:${r.id}:${p.id}`, kind: 'waiting', recId: r.id, title, at: when, n: left });
      } else if (p.state === 'closed_auto') {
        const n = (p.closed ?? []).length || (p.tasks ?? []).length;
        if (n) items.push({ key: `c:${r.id}:${p.id}`, kind: 'closed', recId: r.id, title, at: when, n });
      }
    }
    for (const x of r.effects?.repeats ?? []) {
      if (x.state === 'waiting') items.push({ key: `r:${r.id}:${x.id}`, kind: 'repeat', recId: r.id, title, at, label: String(x.label ?? '') });
    }
    const answered = new Set((r.answers ?? []).filter((x) => x.state === 'answered').map((x) => questionKey(x.q)));
    for (const x of r.answers ?? []) {
      const q = String(x.q ?? '');
      const qk = questionKey(q);
      if (x.state === 'answered') items.push({ key: `a:${r.id}:${qk}`, kind: 'answered', recId: r.id, title, at: ms(x.answered_at) ? x.answered_at : x.at, q, a: x.a ?? '' });
      else if ((x.state === 'waiting' || x.state === 'asking') && !answered.has(qk)) {
        items.push({ key: `q:${r.id}:${qk}`, kind: 'question', recId: r.id, title, at: x.at, q, why: x.why ?? null, getting: askingFresh(x, now) });
      }
    }
  }
  const order = { answered: 0, question: 1, waiting: 2, repeat: 3, closed: 4 };
  const seen = new Set();
  return items
    .filter((i) => ms(i.at) >= from && !gone.has(i.key))
    .sort((a, b) => ms(b.at) - ms(a.at) || order[a.kind] - order[b.kind])
    .filter((i) => !seen.has(i.key) && seen.add(i.key));
}

const plural = (n, one, many) => (n === 1 ? one : many);

export function stripLine(items) {
  const sum = (kind) => (items ?? []).filter((i) => i.kind === kind).reduce((s, i) => s + (i.n ?? 1), 0);
  const closed = sum('closed');
  const waiting = sum('waiting') + sum('repeat');
  const questions = (items ?? []).filter((i) => i.kind === 'question').length;
  const answered = (items ?? []).find((i) => i.kind === 'answered');
  const parts = [
    closed ? `Closed ${closed} ${plural(closed, 'task', 'tasks')}` : null,
    waiting ? `${waiting} waiting for you` : null,
    questions ? `${questions} ${plural(questions, 'question', 'questions')} waiting` : null,
    answered ? `Answered: ${answered.q}` : null,
  ].filter(Boolean).slice(0, 2);
  return parts.length ? parts.join(' · ') : null;
}
