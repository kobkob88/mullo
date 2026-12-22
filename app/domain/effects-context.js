import { repeatsEvery } from './repeat.js';
import { localDate } from '../core/dates.js';
import { threadTops } from './effects-result.js';
import { isReplyTask } from './claude-question.js';

export const MAX_TASKS = 100;
export const OPEN = new Set(['open', 'in_progress']);
const ms = (s) => Date.parse(s ?? '') || 0;
export const newestFirst = (a, b) => (a.recorded_at < b.recorded_at ? 1 : a.recorded_at > b.recorded_at ? -1 : 0);

const STOP = new Set(['the', 'and', 'for', 'with', 'about', 'from', 'that', 'this', 'into', 'our', 'you', 'your', 'his', 'her', 'they', 'them', 'was', 'were', 'are', 'has', 'have', 'had', 'not', 'but', 'all', 'any', 'can', 'will', 'she', 'him', 'its', 'out', 'get', 'got']);
const wordsOf = (s) => String(s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => (w.length >= 3 || /^\d{2}$/.test(w)) && !STOP.has(w));

export function pickCandidates(actions, recordings, rec, text, max = MAX_TASKS) {
  const notes = new Map(recordings.map((r) => [r.id, r]));
  const said = new Set(wordsOf(text));
  const shares = (a) => wordsOf(`${a.label} ${a.context ?? ''}`).some((w) => said.has(w));
  const newest = (a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0);
  const recorded = ms(rec.recorded_at);
  const before = (a) => !recorded || (ms(a.created_at) > 0 && ms(a.created_at) <= recorded);
  const about = aboutOf(recordings);
  const open = actions.filter((a) => OPEN.has(a.status) && a.recording_id !== rec.id
    && !notes.get(a.recording_id)?.transcript_only && before(a) && !isReplyTask(a));
  return [...open.filter(shares).sort(newest), ...open.filter((a) => !shares(a)).sort(newest)].slice(0, max).map((a) => {
    const n = notes.get(a.recording_id);
    const repeats = repeatsEvery(a);
    return { id: a.id, label: a.label, context: a.context ?? null, note_id: a.recording_id ?? '', note_title: n?.title ?? '', note_date: n?.local_date ?? null, due: a.due_date ?? null, ...(repeats ? { repeats } : {}),
      ...(about(a.recording_id) ? { about: about(a.recording_id) } : {}),
      ...(!n?.local_date && ms(a.created_at) ? { made: localDate(new Date(a.created_at)) } : {}) };
  });
}

export function aboutOf(recordings) {
  const byId = new Map(recordings.map((r) => [r.id, r]));
  const top = threadTops(recordings);
  return (id) => {
    if (!byId.has(id)) return null;
    const first = byId.get(top(id));
    return first && first.id !== id && !first.transcript_only ? String(first.title ?? '').trim() || null : null;
  };
}

export function summaryLines(rec) {
  return (rec.summary?.blocks ?? []).flatMap((b) => b.items ?? []).filter((x) => typeof x === 'string');
}

export const RECENT_DAYS = 3;
export const RECENT_NOTES = 15;
const RECENT_LINES = 4;
export function headlinesFor(recordings, rec) {
  const recorded = ms(rec.recorded_at);
  const barred = barredFor(recordings, rec);
  const about = aboutOf(recordings);
  const since = (recorded || Date.now()) - RECENT_DAYS * 24 * 60 * 60_000;
  let recent = 0;
  return recordings
    .filter((r) => r.id !== rec.id && !r.transcript_only && !barred(r.id) && String(r.title ?? '').trim()
      && (!recorded || !ms(r.recorded_at) || ms(r.recorded_at) <= recorded))
    .sort(newestFirst)
    .map((r) => {
      const lines = recent < RECENT_NOTES && ms(r.recorded_at) >= since ? summaryLines(r).slice(0, RECENT_LINES) : [];
      if (lines.length) recent += 1;
      return { id: r.id, title: r.title, date: r.local_date ?? null, ...(about(r.id) ? { about: about(r.id) } : {}), ...(lines.length ? { summary: lines } : {}) };
    });
}

export function unlinkedFrom(rec) {
  const f = rec?.effects?.filing;
  const m = rec?.effects?.maybe;
  const no = m?.state === 'no' ? [m.id] : [];
  if (f?.kind !== 'follow_up' && f?.kind !== 'related') return no;
  return [...no, f.state === 'not_this' ? f.follows?.id : null, f.also?.state === 'not_this' ? f.also.id : null].filter(Boolean);
}
function barredFor(recordings, rec) {
  const from = unlinkedFrom(rec);
  if (!from.length) return () => false;
  const top = threadTops(recordings);
  const tops = new Set(from.map(top));
  return (id) => tops.has(top(id));
}

export const MAX_ADDED = 2;
export function withSeparated(picked, recordings, heads) {
  const about = new Map(heads.filter((h) => h.about).map((h) => [h.id, h.about]));
  const entry = (id) => ({ id, ...(about.has(id) ? { about: about.get(id) } : {}) });
  const list = (picked?.candidates ?? []).filter((c) => c?.id).map((c) => entry(c.id));
  const cut = recordings.filter((r) => r.effects?.filing?.kind === 'follow_up' && r.effects.filing.state === 'not_this' && r.effects.filing.follows?.id).sort(newestFirst);
  if (!list.length || !cut.length) return { candidates: list };
  const top = threadTops(recordings);
  const pairs = cut.map((r) => ({ id: r.id, own: top(r.id), old: top(r.effects.filing.follows.id) })).filter((p) => p.own !== p.old);
  const sendable = new Set(heads.map((h) => h.id));
  const named = new Set(list.map((c) => top(c.id)));
  let added = 0;
  for (const p of pairs) {
    if (added >= MAX_ADDED) break;
    if (!named.has(p.old) || list.some((c) => top(c.id) === p.own) || !sendable.has(p.id)) continue;
    list.push(entry(p.id));
    added += 1;
  }
  return { candidates: list.map((c) => {
    const over = list.filter((x) => pairs.some((p) => p.own === top(c.id) && p.old === top(x.id))).map((x) => x.id);
    return over.length ? { ...c, over } : c;
  }) };
}

export function candidatesFor(picked, recordings, actions, threadOf = null) {
  const notes = new Map(recordings.map((r) => [r.id, r]));
  const abouts = new Map((picked?.candidates ?? []).map((c) => [c?.id, c?.about]));
  const over = new Map((picked?.candidates ?? []).map((c) => [c?.id, c?.over]));
  return (picked?.candidates ?? []).map((c) => notes.get(c?.id)).filter((r) => r && !r.transcript_only).map((r) => ({
    id: r.id, title: r.title ?? '', date: r.local_date ?? null, summary: summaryLines(r),
    ...(threadOf ? { thread: threadOf(r.id) } : {}),
    ...(abouts.get(r.id) ? { about: abouts.get(r.id) } : {}),
    ...(over.get(r.id)?.length ? { over: over.get(r.id) } : {}),
    tasks: actions.filter((a) => a.recording_id === r.id && OPEN.has(a.status)).map((a) => a.label),
    closed: actions.filter((a) => a.recording_id === r.id && (a.status === 'done' || a.status === 'cancelled')).length,
  }));
}
