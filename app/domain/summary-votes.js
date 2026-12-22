import { newId } from '../core/ids.js';
import { disk } from '../core/disk.js';

export const REASONS = [
  ['missed', 'Missed something'], ['facts', 'Wrong facts'], ['names', 'Wrong names'],
  ['long', 'Too long'], ['short', 'Too short'], ['language', 'Wrong language'],
  ['broke', 'Something broke'],
];
const REASON_IDS = new Set(REASONS.map(([id]) => id));
export function reportText(reasons, text) {
  const names = Object.fromEntries(REASONS);
  const why = reasons.map((r) => names[r] ?? r).join(', ');
  return ['Summary thumbs-down.', why ? `What went wrong: ${why}.` : null, text || null].filter(Boolean).join(' ');
}
export const MAX_TEXT = 1000;
const KEY = 'echo:summary-votes';
const KEEP = 500;
const MAX_MS = 24 * 60 * 60_000;

let server = null;
let account = null;
export function useSummaryVotes(url, acct) {
  server = url || null;
  account = acct ?? null;
}

const all = () => {
  const v = disk.get(KEY, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
};
const summaryKey = (rec) => String(rec?.processed_at ?? '');

export function votable(rec, { working = false } = {}) {
  return Boolean(rec?.summary?.blocks?.length) && rec.engine !== 'local' && !rec.transcript_only
    && rec.status === 'ready' && !working;
}

export function voteOf(rec) {
  const v = rec?.id ? all()[rec.id] : null;
  return v && v.for === summaryKey(rec) && (v.vote === 'up' || v.vote === 'down') ? v : null;
}

function keep(recId, v) {
  const next = { ...all() };
  if (v) next[recId] = v; else delete next[recId];
  const ids = Object.keys(next);
  if (ids.length > KEEP) ids.sort((a, b) => (next[a].at ?? 0) - (next[b].at ?? 0)).slice(0, ids.length - KEEP).forEach((id) => delete next[id]);
  disk.set(KEY, next);
}

export function aboutNote(rec) {
  const d = Math.round(Number(rec?.duration_ms) || 0);
  return {
    recording: rec.id,
    model: typeof rec.summary_model === 'string' && rec.summary_model ? rec.summary_model.slice(0, 61) : 'unknown',
    format: typeof rec.template === 'string' ? rec.template.slice(0, 64) : '',
    duration_ms: Math.min(MAX_MS, Math.max(0, d)),
  };
}

const cleanReasons = (list) => [...new Set((list ?? []).filter((r) => REASON_IDS.has(r)))];
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);

function send(body) {
  if (!server || !account) return;
  try {
    Promise.resolve(account().server(server, '/api/summary/vote', body)).catch(() => {});
  } catch {  }
}

export function voteBody(rec, v) {
  const down = v?.vote === 'down';
  return { event: 'vote', id: v.id, ...aboutNote(rec), vote: v?.vote ?? null, reasons: down ? cleanReasons(v.reasons) : [], text: down ? oneLine(v.text) : '' };
}

export function castVote(rec, vote) {
  const was = voteOf(rec);
  const at = Date.now();
  if (was?.vote === vote) {
    keep(rec.id, null);
    send(voteBody(rec, { ...was, vote: null }));
    return null;
  }
  const v = { id: was?.id ?? newId(), vote, reasons: vote === 'down' ? (was?.reasons ?? []) : [], text: vote === 'down' ? (was?.text ?? '') : '', for: summaryKey(rec), at };
  keep(rec.id, v);
  send(voteBody(rec, v));
  return v;
}

export function explainVote(rec, { reasons = [], text = '' } = {}) {
  const was = voteOf(rec);
  if (was?.vote !== 'down') return null;
  const said = oneLine(text);
  const words = said && was.text && !was.text.includes(said) ? oneLine(`${was.text} · ${said}`) : said || was.text || '';
  const v = { ...was, reasons: cleanReasons(reasons), text: words, at: Date.now() };
  keep(rec.id, v);
  send(voteBody(rec, v));
  return v;
}

export function noteSummariseAgain(rec) {
  const was = voteOf(rec);
  send({ event: 'again', id: newId(), ...aboutNote(rec), ...(was ? { vote_id: was.id } : {}) });
  if (was) keep(rec.id, null);
}

export function noteSummaryEdit(rec) {
  const was = voteOf(rec);
  send({ event: 'edit', id: newId(), ...aboutNote(rec), ...(was ? { vote_id: was.id } : {}) });
}
