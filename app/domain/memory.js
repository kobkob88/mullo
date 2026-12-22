import { getSettings, updateSettings, parseVocabulary, MAX_VOCABULARY } from '../core/settings.js';
import { applyMany, docForPass, importLines, importPlan, docText } from '../core/memory-doc.js';
import { localDate } from '../core/dates.js';
import { disk } from '../core/disk.js';
import { emit } from '../core/bus.js';
import { memoryStep, effectsAllowed, keepsMemory, notNow } from './effects.js';
import { listRecordings } from './recordings.js';
import { summaryLines } from './effects-context.js';
import { requestsByNote } from './agent.js';

export const BUILD_NOTES = 40;
export const BUILD_BATCHES = 10;
const TIDY = 'echo:memory:tidy';
const ms = (s) => Date.parse(s ?? '') || 0;

async function claudeSince(since) {
  const out = [];
  for (const [noteId, rows] of await requestsByNote()) {
    for (const r of rows) {
      const body = r.result?.body;
      const at = r.result?.created_at ?? r.done_at ?? r.updated_at;
      if (typeof body === 'string' && body.trim() && ms(at) > ms(since)) out.push({ note_id: noteId, text: body, at });
    }
  }
  return out.sort((a, b) => ms(a.at) - ms(b.at)).slice(-5);
}

let tidying = null;
export function tidyToday(opts) {
  if (!tidying) tidying = tidyOnce(opts).finally(() => { tidying = null; });
  return tidying;
}
async function tidyOnce({ today = localDate() } = {}) {
  if (!keepsMemory() || !effectsAllowed()) return 'off';
  const s = getSettings();
  const kept = disk.get(TIDY, {}) ?? {};
  if (s.memoryDoc.tidied === today || kept.day === today) return 'done';
  const lastTidy = s.memoryDoc.changes.filter((c) => c.kind === 'tidy').at(-1)?.at ?? null;
  const changed = !s.memoryDoc.tidied || s.memoryDoc.changes.some((c) => c.kind !== 'tidy' && ms(c.at) > ms(lastTidy));
  const claude = await claudeSince(kept.claudeSince ?? lastTidy ?? null).catch(() => []);
  const stamp = (extra = {}) => disk.set(TIDY, { ...kept, day: today, ...extra });
  if ((!changed && !claude.length) || (!s.memoryDoc.lines.length && !claude.length)) {
    stamp();
    updateSettings({ memoryDoc: { ...s.memoryDoc, tidied: today } });
    return 'same';
  }
  let out;
  try {
    out = await memoryStep({ stage: 'memory_tidy', doc: docForPass(s.memoryDoc), claude: claude.map(({ note_id, text }) => ({ note_id, text })), today });
  } catch (err) {
    if (notNow(err)) return 'later';
    stamp();
    return { state: 'failed', error: String(err?.message ?? err) };
  }
  stamp(claude.length ? { claudeSince: claude.at(-1).at } : {});
  const now = getSettings();
  const merged = out?.merges ?? [];
  const res = applyMany(now.memoryDoc, {
    adds: (out?.adds ?? []).map((a) => ({ section: a.section, text: a.text, by: 'claude', from_note: a.from_note })),
    removes: [...(out?.drops ?? []), ...merged.flatMap((m) => m.lines.slice(1))],
    moves: out?.moves ?? [],
    rewrites: merged.map((m) => ({ line: m.lines[0], text: m.text })),
  }, { kind: 'tidy', by: 'mullo', at: new Date().toISOString(), vocabulary: now.vocabulary });
  updateSettings({ memoryDoc: { ...res.doc, tidied: today } });
  emit('memory', { tidied: true });
  return { state: 'tidied', change: res.change };
}

export async function buildFromNotes({ onProgress = () => {} } = {}) {
  const notes = (await listRecordings()).filter((r) => !r.transcript_only && !r.deleted_at && (summaryLines(r).length || r.title))
    .slice(0, BUILD_NOTES * BUILD_BATCHES)
    .map((r) => ({ id: r.id, title: r.title ?? '', date: r.local_date ?? null, summary: summaryLines(r) }))
    .filter((n) => n.summary.length);
  const adds = [];
  let batches = 0;
  let read = 0;
  let stopped = null;
  const doc = getSettings().memoryDoc;
  for (let i = 0; i < notes.length; i += BUILD_NOTES) {
    const batch = notes.slice(i, i + BUILD_NOTES);
    const seen = [...docForPass(doc), ...adds.map((a, k) => ({ id: `new-${k}`, section: a.section, text: a.text, by: 'mullo' }))];
    try {
      const out = await memoryStep({ stage: 'memory_build', notes: batch, doc: seen, today: localDate() });
      for (const a of out?.add ?? []) if (!adds.some((x) => x.text.toLocaleLowerCase() === a.text.toLocaleLowerCase())) adds.push(a);
    } catch (err) {
      stopped = String(err?.message ?? err);
      break;
    }
    batches += 1;
    read += batch.length;
    onProgress({ read, of: notes.length, found: adds.length });
  }
  return { adds, read, batches, of: notes.length, ...(stopped ? { stopped } : {}) };
}

export function saveBuild(adds) {
  const s = getSettings();
  const res = applyMany(s.memoryDoc, { adds: adds.map((a) => ({ section: a.section, text: a.text, by: 'mullo', from_note: a.from_note })) },
    { kind: 'build', by: 'mullo', at: new Date().toISOString(), vocabulary: s.vocabulary });
  if (res.change) updateSettings({ memoryDoc: res.doc });
  return { added: res.added, left: res.left };
}

export async function sortImport(text) {
  const lines = importLines(text);
  const s = getSettings();
  let sorted = null;
  if (lines.length && effectsAllowed()) {
    try {
      sorted = (await memoryStep({ stage: 'memory_sort', lines, doc: docForPass(s.memoryDoc), today: localDate() }))?.lines ?? null;
    } catch {
      sorted = null;
    }
  }
  return { rows: importPlan(lines, s.memoryDoc, s.vocabulary, sorted), sortedBy: sorted ? 'ai' : 'rule' };
}

export function addImport(rows) {
  const s = getSettings();
  const names = rows.filter((r) => r.section === 'names').flatMap((r) => r.text.split(/,\s*/));
  const lines = rows.filter((r) => r.section !== 'names');
  const vocab = names.length ? parseVocabulary([...s.vocabulary, ...names].join('\n')).slice(0, MAX_VOCABULARY) : s.vocabulary;
  const res = applyMany(s.memoryDoc, { adds: lines.map((r) => ({ section: r.section, text: r.text, by: 'import' })) },
    { kind: 'import', by: 'import', at: new Date().toISOString(), vocabulary: vocab });
  updateSettings({ ...(res.change ? { memoryDoc: res.doc } : {}), ...(vocab !== s.vocabulary ? { vocabulary: vocab } : {}) });
  return { added: res.added + (vocab.length - s.vocabulary.length), left: res.left };
}

export const exportText = () => {
  const s = getSettings();
  return docText(s.memoryDoc, s.vocabulary);
};
