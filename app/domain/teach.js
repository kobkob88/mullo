import { newId } from '../core/ids.js';
import { localDate } from '../core/dates.js';
import { getRecording, fixNameInNote, teachRecording } from './recordings.js';
import { transcriptFor, saveTranscript } from './transcripts.js';
import { actionsFor, renameAction, setActionStatus } from './actions.js';
import { fixInNote, lineFixes, mergeFixes } from './corrections.js';
import { memoryToSend } from '../core/settings.js';
import { disk } from '../core/disk.js';
import { on } from '../core/bus.js';

let engine = null;
export function useTeach(e) { engine = e?.teach ? e : null; }

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const SWAP_WORDS = 3;
const plainSide = (s) => s && !/\d/.test(s) && s.split(' ').length <= SWAP_WORDS;

export function localSwap(text) {
  const t = oneLine(text).replace(/[.!]+$/, '');
  const arrow = t.match(/^(.+?)\s*(?:->|→|=>)\s*(.+)$/u);
  const not = t.match(/^(.+?),?\s+not\s+(.+)$/iu);
  const [heard, meant] = arrow ? [arrow[1], arrow[2]] : not ? [not[2], not[1]] : [];
  const h = oneLine(heard).replace(/,$/, '');
  const m = oneLine(meant).replace(/,$/, '');
  return plainSide(h) && plainSide(m) && h !== m ? { heard: h, meant: m } : null;
}

async function notePayload(rec) {
  const [transcript, actions] = await Promise.all([transcriptFor(rec.id), actionsFor(rec.id)]);
  return {
    transcript, actions,
    note: {
      title: rec.title ?? null,
      summary: rec.summary ?? null,
      sections: (rec.sections ?? []).map((s) => ({ title: s.title ?? null, summary: s.summary ?? null })),
      tasks: actions.map((a) => ({ id: a.id, label: a.label, status: a.status, due_date: a.due_date ?? null })),
      segments: (transcript?.segments ?? []).map((s) => ({ speaker: s.speaker ?? null, text: s.text })),
      speakers: rec.speakers ?? {},
    },
  };
}

export async function askTeach(recId, text, turns = []) {
  const said = oneLine(text);
  if (!said) return { ok: false, error: 'Tell Mullo what\'s wrong first.' };
  const rec = await getRecording(recId);
  if (!rec) return { ok: false, error: 'That note is gone.' };
  const { note } = await notePayload(rec);
  const swap = turns.length ? null : localSwap(said);
  if (swap) {
    const { count } = fixInNote({ ...note, actions: note.tasks.map((t) => ({ ...t, context: null })), title: rec.title_edited ? null : rec.title }, swap.heard, swap.meant);
    if (count) return { ok: true, stamp: rec.updated_at, local: { ...swap, count } };
  }
  if (!engine) return { ok: false, error: 'Teach Mullo needs Mullo\'s server (you\'re offline or signed out).' };
  try {
    const out = await engine.teach({ text: said, turns, note, memory: memoryToSend(), today: localDate() });
    const label = new Map(note.tasks.map((t) => [String(t.id), t.label]));
    const changes = Array.isArray(out?.changes)
      ? out.changes.map((c) => (c.kind === 'task_status' && label.has(String(c.id)) ? { ...c, task: label.get(String(c.id)) } : c))
      : out?.changes;
    return { ok: true, stamp: rec.updated_at, ...out, changes };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err), code: err?.code };
  }
}

const CHANGED = 'The note changed since the preview - have another look and Teach again.';

export const TEACH_GROUPS = [
  ['Title', ['title']], ['Summary', ['summary']], ['Sections', ['section_title', 'section_summary']],
  ['Tasks', ['task', 'task_status']], ['Speakers', ['speaker']], ['Transcript', ['line']],
];
const placeOf = (kind) => TEACH_GROUPS.find(([, kinds]) => kinds.includes(kind))?.[0] ?? 'Other';
const bare = (s) => s.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

export function swapOf(c) {
  if (c.kind === 'task_status' || c.kind === 'speaker') return null;
  const d = wordDiff(c.before, c.after).filter((x) => x.op !== 'same');
  if (d.length !== 2 || d[0].op !== 'del' || d[1].op !== 'ins') return null;
  const from = bare(d[0].text);
  const to = bare(d[1].text);
  return from && to && from !== to ? { from, to } : null;
}

export function groupChanges(changes = []) {
  const swaps = new Map();
  for (const c of changes) {
    const s = swapOf(c);
    if (!s) continue;
    const key = `${s.from}\u0000${s.to}`;
    if (!swaps.has(key)) swaps.set(key, { swap: s, changes: [] });
    swaps.get(key).changes.push(c);
  }
  const grouped = [...swaps.values()].filter((g) => g.changes.length >= 2);
  const inSwap = new Set(grouped.flatMap((g) => g.changes));
  const fixes = grouped.map(({ swap, changes: list }) => ({
    name: `${swap.from} → ${swap.to}`, swap,
    places: TEACH_GROUPS.map(([name]) => [name, list.filter((c) => placeOf(c.kind) === name).length]).filter(([, n]) => n),
    changes: TEACH_GROUPS.flatMap(([, kinds]) => list.filter((c) => kinds.includes(c.kind))),
  }));
  const rest = changes.filter((c) => !inSwap.has(c));
  return [...fixes, ...TEACH_GROUPS
    .map(([name, kinds]) => ({ name, changes: rest.filter((c) => kinds.includes(c.kind)) }))
    .filter((g) => g.changes.length)];
}

export function wordDiff(before, after) {
  const a = String(before ?? '').split(/(?<=\s)/u);
  const b = String(after ?? '').split(/(?<=\s)/u);
  if (a.length * b.length > 160_000) return [{ text: String(before ?? ''), op: 'del' }, { text: String(after ?? ''), op: 'ins' }];
  const key = (w) => w.trim();
  const L = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    L[i][j] = key(a[i]) === key(b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  }
  const out = [];
  const push = (text, op) => { const last = out.at(-1); if (last?.op === op) last.text += text; else out.push({ text, op }); };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (key(a[i]) === key(b[j])) { push(b[j], 'same'); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) push(a[i++], 'del'); else push(b[j++], 'ins');
  }
  while (i < a.length) push(a[i++], 'del');
  while (j < b.length) push(b[j++], 'ins');
  return out;
}

export const MAX_CORRECTIONS = 20;
const CORRECTION_CHANGES = 10;
export function keepCorrection(earlier, preview, picks) {
  const said = [...new Set((preview.said ?? [preview.text]).map(oneLine).filter(Boolean))].join(' / ').slice(0, 400);
  const changes = picks.slice(0, CORRECTION_CHANGES).map((c) => ({
    kind: c.kind, before: oneLine(c.before).slice(0, 300), after: oneLine(c.after).slice(0, 300),
  }));
  const list = Array.isArray(earlier) ? earlier : [];
  return [...list, { text: said, at: new Date().toISOString(), changes }].slice(-MAX_CORRECTIONS);
}

export async function applyTeach(recId, preview, ticked) {
  if (preview?.local) {
    const { heard, meant } = preview.local;
    return fixNameInNote({ id: recId, updated_at: preview.stamp }, heard, meant);
  }
  const rec = await getRecording(recId);
  if (!rec) return { ok: false, error: 'That note is gone.' };
  if (preview.stamp && rec.updated_at !== preview.stamp) return { ok: false, error: CHANGED };
  const picks = (preview.changes ?? []).filter((c) => ticked.includes(c.ref));
  if (!picks.length) return { ok: false, error: 'Tick at least one change.' };

  const [transcript, actions] = await Promise.all([transcriptFor(rec.id), actionsFor(rec.id)]);
  const patch = {};
  const summary = rec.summary ? structuredClone(rec.summary) : null;
  const sections = structuredClone(rec.sections ?? []);
  const speakers = { ...(rec.speakers ?? {}) };
  const segments = (transcript?.segments ?? []).map((s) => ({ ...s }));
  const fixes = [];
  const taskWork = [];
  let count = 0;
  for (const c of picks) {
    const same = (now) => oneLine(now) === c.before;
    if (c.kind === 'title' && same(rec.title)) { patch.title = c.after; count += 1; }
    else if (c.kind === 'summary' && same(summary?.blocks?.[c.block]?.items?.[c.item])) { summary.blocks[c.block].items[c.item] = c.after; patch.summary = summary; count += 1; }
    else if (c.kind === 'section_title' && same(sections[c.section]?.title)) { sections[c.section].title = c.after; patch.sections = sections; count += 1; }
    else if (c.kind === 'section_summary' && same(sections[c.section]?.summary)) { sections[c.section].summary = c.after; patch.sections = sections; count += 1; }
    else if (c.kind === 'speaker') { speakers[c.label] = c.after.slice(0, 40); patch.speakers = speakers; count += 1; }
    else if (c.kind === 'line' && same(segments[c.index]?.text)) { segments[c.index].text = c.after; fixes.push(...lineFixes(c.before, c.after)); count += 1; }
    else if ((c.kind === 'task' || c.kind === 'task_status') && actions.some((a) => a.id === c.id)) taskWork.push(c);
  }
  if (fixes.length) patch.transcript_fixes = mergeFixes(rec.transcript_fixes, fixes);
  if (count || taskWork.length) patch.corrections = keepCorrection(rec.corrections, preview, picks);

  const batch = newId();
  const reason = `taught Mullo: "${oneLine(preview.text).slice(0, 60)}"`;
  if (Object.keys(patch).length) {
    const res = await teachRecording(rec, patch, { reason, batch });
    if (!res.ok) return { ok: false, error: CHANGED };
  }
  let failed = 0;
  if (segments.some((s, i) => s.text !== transcript?.segments?.[i]?.text)) {
    const t = await saveTranscript(rec.id, segments, { language: transcript.language, origin: transcript.origin, reason, batch, expected: transcript.updated_at });
    if (!t.ok) failed += 1;
  }
  for (const c of taskWork) {
    const action = actions.find((a) => a.id === c.id);
    if (c.kind === 'task' && oneLine(action.label) !== c.before) continue;
    if (c.kind === 'task_status' && action.status !== c.before) continue;
    const r = c.kind === 'task'
      ? await renameAction(action, c.after, { reason, batch })
      : await setActionStatus(action, c.after, { reason, batch });
    if (r.ok) count += 1; else failed += 1;
  }
  return failed ? { ok: false, error: 'Applied, but part of the note changed meanwhile and kept that change.', count, batch } : { ok: true, count, batch };
}

let reportServer = null;
let reportAccount = null;
export function useTeachReport(url, account) {
  reportServer = url || null;
  reportAccount = account ?? null;
}

export function langOf(text) {
  const s = String(text ?? '');
  const he = /\p{Script=Hebrew}/u.test(s);
  const en = /\p{Script=Latin}/u.test(s);
  return he && en ? 'mixed' : he ? 'he' : 'en';
}

export const placeKey = (c) => (c.kind === 'line' ? `line:${c.index}` : c.kind === 'summary' ? `summary:${c.block}.${c.item}`
  : c.kind?.startsWith('section') ? `${c.kind}:${c.section}` : c.kind === 'task' || c.kind === 'task_status' ? `${c.kind}:${c.id}`
    : c.kind === 'speaker' ? `speaker:${c.label}` : String(c.kind));

const LEFT_WHY = ['misquoted', 'number'];
export function teachReportBody({ outcome, preview = null, ticked = [], rounds = 0, waits = [], text = '', platform = 'browser' }) {
  const left = preview?.left ?? [];
  const dropped = Number(preview?.dropped) || 0;
  const misquoted = left.filter((l) => l.why === 'misquoted').length;
  const number = left.filter((l) => l.why === 'number').length;
  const proposed = outcome === 'local' ? 0 : (preview?.changes?.length ?? 0);
  return {
    event: 'teach', platform, lang: langOf(text),
    model: outcome === 'local' ? 'local' : String(preview?.engine ?? 'unknown').slice(0, 61),
    outcome, proposed,
    kept: outcome === 'applied' ? (preview?.changes ?? []).filter((c) => ticked.includes(c.ref)).length : 0,
    misquoted, number, other: Math.max(0, dropped - left.filter((l) => LEFT_WHY.includes(l.why)).length),
    rounds: Math.min(3, rounds), waits: waits.slice(-4).map((ms) => Math.min(120_000, Math.max(0, Math.round(ms)))),
  };
}

const RECENT = 'echo:teach:recent';
const DAY_MS = 24 * 60 * 60_000;
const recentTeaches = (now = Date.now()) => (disk.get(RECENT, []) ?? []).filter((r) => now - r.at < DAY_MS);

function send(body) {
  if (!reportServer || !reportAccount) return;
  try {
    Promise.resolve(reportAccount().server(reportServer, '/api/teach/report', body)).catch(() => {});
  } catch {  }
}

export function reportTeach(session, applied = null) {
  const body = teachReportBody(session);
  send(body);
  if (!applied || session.outcome !== 'applied') return body;
  const places = (session.preview?.changes ?? []).filter((c) => session.ticked.includes(c.ref)).map(placeKey);
  const now = Date.now();
  const kept = [];
  for (const r of recentTeaches(now)) {
    const overlap = r.recId === applied.recId ? r.places.filter((p) => places.includes(p)).length : 0;
    if (overlap) send({ event: 'again', platform: r.platform, lang: r.lang, model: r.model, again: overlap });
    if (!overlap) kept.push(r);
  }
  kept.push({ batch: applied.batch, recId: applied.recId, places, kept: body.kept, model: body.model, lang: body.lang, platform: body.platform, at: now });
  disk.set(RECENT, kept.slice(-20));
  return body;
}

on('reverted', (batch) => {
  if (!batch) return;
  const all = recentTeaches();
  const hit = all.find((r) => r.batch === batch);
  if (!hit) return;
  send({ event: 'again', platform: hit.platform, lang: hit.lang, model: hit.model, again: hit.kept });
  disk.set(RECENT, all.filter((r) => r !== hit));
});
