import { search } from './search.js';
import { addDays } from '../core/dates.js';
import { repeatsEvery } from './repeat.js';

export const MAX_CONTEXT = 12;
const MIN_MATCHES = 4;

function summaryText(rec) {
  return (Array.isArray(rec.summary?.blocks) ? rec.summary.blocks : []).map((b) => `${b?.heading ?? ''}: ${(Array.isArray(b?.items) ? b.items : []).join('; ')}`).join(' / ');
}

export function pickContext(question, { recordings, actions, transcripts }, { includeTranscripts = true, max = MAX_CONTEXT, first = [], today = null } = {}) {
  const byId = new Map(recordings.map((r) => [r.id, r]));
  const chosen = [];
  const add = (r) => { if (r && chosen.length < max && !chosen.includes(r)) chosen.push(r); };
  for (const id of first) add(byId.get(id));
  const day = today ? namedDay(question, today) : null;
  if (day) {
    recordings.filter((r) => r.local_date === day)
      .sort((a, b) => (Number(b.duration_ms) || 0) - (Number(a.duration_ms) || 0))
      .forEach(add);
  }
  const hits = search(question, { recordings, actions, transcripts: includeTranscripts ? transcripts : [] });
  for (const h of hits) add(h.recording);
  if (chosen.length < MIN_MATCHES) {
    const recent = [...recordings].sort((a, b) => (a.recorded_at < b.recorded_at ? 1 : -1));
    for (const r of recent) add(r);
  }
  const tById = new Map(transcripts.map((t) => [t.recording_id, t]));
  return chosen.map((r) => recordingForAI(r, { actions, transcript: tById.get(r.id), includeTranscripts }));
}

const DAY_WORDS = [[/\b(today|tonight|this morning|this afternoon|this evening)\b|היום|сегодня/i, 0], [/\byesterday\b|אתמול|вчера/i, -1]];
export function namedDay(question, today) {
  const hit = DAY_WORDS.find(([re]) => re.test(String(question ?? '')));
  return hit ? addDays(today, hit[1]) : null;
}

export function recordingForAI(r, { actions = [], transcript = null, includeTranscripts = true } = {}) {
  return {
    id: r.id,
    title: r.title,
    date: r.local_date,
    duration_ms: Number.isFinite(r.duration_ms) ? Math.round(r.duration_ms) : null,
    summary: summaryText(r),
    tasks: actions.filter((a) => a.recording_id === r.id && a.status !== 'cancelled')
      .map((a) => ({ id: a.id, label: a.label, status: a.status, due_date: a.due_date ?? null, ...(repeatsEvery(a) ? { repeats: repeatsEvery(a) } : {}) })),
    updates: (r.updates ?? []).map((u) => ({ date: u.date, text: u.text })),
    transcript: includeTranscripts
      ? (transcript?.segments ?? []).map((s) => (s.speaker ? `${r.speakers?.[s.speaker] ?? s.speaker}: ${s.text}` : s.text)).join(' ')
      : '',
  };
}
