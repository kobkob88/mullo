import { h, userText } from '../dom.js';
import { ctx } from '../context.js';
import { group, switchRow, linkRow, subpage } from './kit.js';
import { getSettings, updateSettings, parseVocabulary, undoMemoryChange, memoryVersions } from '../../core/settings.js';
import { sectionsOf, docChars, editSections, MAX_DOC_CHARS, LINE_SECTIONS, SECTION_TITLE, IMPORT_PROMPT, cleanDoc } from '../../core/memory-doc.js';
import { relativeDay, localDate } from '../../core/dates.js';
import { copyText, shareText } from '../../core/native.js';
import { newId } from '../../core/ids.js';
import { stepKnown, serverStep } from '../../core/cloud-sync.js';
import { buildFromNotes, saveBuild, sortImport, addImport, exportText, BUILD_NOTES, BUILD_BATCHES } from '../../domain/memory.js';

const TAG = { you: 'yours', teach: 'from Teach', claude: 'from Claude', import: 'imported' };
const ms = (s) => Date.parse(s ?? '') || 0;
export function ago(iso, now = Date.now()) {
  const d = now - ms(iso);
  if (!ms(iso)) return null;
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.round(d / 60_000)} min ago`;
  if (d < 86_400_000) return `${Math.round(d / 3_600_000)} h ago`;
  return relativeDay(localDate(new Date(ms(iso))));
}
const dayOf = (iso) => (ms(iso) ? new Date(ms(iso)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null);

let editing = false;
const importing = { text: '', rows: null, sortedBy: null, busy: false };
const building = { busy: false, progress: null, preview: null, ticked: new Set(), error: null };
export function leave(section) {
  if (section !== 'memory') editing = false;
  if (section !== 'memory-import') Object.assign(importing, { text: '', rows: null, sortedBy: null, busy: false });
  if (section !== 'memory-build' && !building.busy) Object.assign(building, { progress: null, preview: null, ticked: new Set(), error: null });
}

function lineRow(l, now = Date.now()) {
  const fresh = l.by !== 'you' && now - ms(l.at) < 86_400_000;
  return h('p', { class: ['memory-line', fresh && 'is-fresh'], dir: 'auto' },
    h('span', null, l.text),
    TAG[l.by] ? h('span', { class: 'memory-tag' }, TAG[l.by]) : null,
    l.from_note && l.at ? h('a', { class: 'memory-from', href: `#/rec/${l.from_note}`, 'aria-label': 'Open the note it came from' }, now - ms(l.at) < 86_400_000 ? ago(l.at, now) : dayOf(l.at)) : null);
}

function sectionBlock(s) {
  const id = `memory-${s.key}`;
  return h('section', { class: 'memory-section', 'aria-labelledby': id },
    h('div', { class: 'memory-section__head' },
      h('h2', { class: 'memory-section__title', id }, s.title),
      s.vocabulary ? h('span', { class: 'muted small' }, 'also helps transcription') : null),
    s.vocabulary
      ? (s.lines.length ? h('div', { class: 'memory-chips' }, s.lines.map((v) => userText('span', v, { class: 'memory-chip' })))
        : h('p', { class: 'muted small' }, 'Names of people, clients and products Mullo should spell right.'))
      : (s.lines.length ? s.lines.map((l) => lineRow(l)) : h('p', { class: 'muted small' }, 'Nothing yet.')));
}

function editForm(s) {
  const box = (key, title, value, hint) => h('label', { class: 'stack memory-edit' },
    h('span', { class: 'memory-section__title' }, title),
    h('textarea', { name: key, rows: String(Math.max(3, value.split('\n').length + 1)), dir: 'auto', value, 'aria-label': title, placeholder: hint }));
  return h('form', { class: 'card stack', data: { action: 'memory-save' } },
    LINE_SECTIONS.map((key) => box(key, SECTION_TITLE[key], s.memoryDoc.lines.filter((l) => l.section === key).map((l) => l.text).join('\n'), 'One per line')),
    box('names', 'Names & words', s.vocabulary.join('\n'), 'One name or word per line. Mixing languages? Both spellings on one line, the second in brackets.'),
    h('p', { class: 'muted small' }, 'A line you write or change here is yours: Mullo never removes or rewrites it, it only suggests.'),
    h('div', { class: 'row' },
      h('button', { type: 'submit', class: 'btn' }, 'Save'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'memory-edit', mode: 'view' } }, 'Cancel')));
}

const CHANGE_WORD = { add: 'Added', change: 'Changed', remove: 'Removed', tidy: 'Tidied', import: 'Imported', build: 'Built from your notes', edit: 'You edited', sync: 'Updated from your other devices' };
function changeLine(c) {
  const what = c.kind === 'add' ? c.after[0]?.text : c.kind === 'change' ? c.after[0]?.text : c.kind === 'remove' ? c.before[0]?.text : null;
  const count = c.kind === 'tidy' ? `${c.before.length} ${c.before.length === 1 ? 'line' : 'lines'}`
    : ['import', 'build', 'sync', 'edit'].includes(c.kind) ? `${Math.max(c.after.length, c.before.length)} ${Math.max(c.after.length, c.before.length) === 1 ? 'line' : 'lines'}` : null;
  const from = c.from_note ? (c.note_title ? `, from “${c.note_title}”` : ', from a note') : c.by === 'claude' ? ', from Claude' : '';
  return h('div', { class: 'memory-change' },
    h('p', { class: 'memory-change__text' }, h('b', null, CHANGE_WORD[c.kind] ?? 'Changed'), ' ',
      what ? ['“', userText('bdi', what), '”'] : count ?? '', from, ` · ${ago(c.at) ?? ''}`),
    h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'memory-undo', change: c.id }, 'aria-label': `Undo: ${CHANGE_WORD[c.kind] ?? 'change'}` }, 'Undo'));
}

export const CLAUDE_READS_STEP = 15;
let stepAskedAt = 0;
function claudeReadsReady() {
  const step = stepKnown();
  if (step == null && Date.now() - stepAskedAt > 60_000) {
    stepAskedAt = Date.now();
    serverStep().then((s) => { if (s != null) ctx.refresh(); }, () => {});
  }
  return (step ?? 0) >= CLAUDE_READS_STEP;
}

export function memoryPage() {
  const s = getSettings();
  const doc = s.memoryDoc;
  const live = doc.changes.filter((c) => !c.undone);
  const last = live.at(-1)?.at ?? null;
  const today = live.filter((c) => localDate(new Date(ms(c.at))) === localDate()).length;
  const used = docChars(doc, s.vocabulary);
  return subpage(['Memory ', h('span', { class: 'chip' }, 'Beta')],
    h('p', { class: 'small' }, 'What Mullo knows about you. Mullo keeps it up to date from your notes. You can change anything; Mullo never removes a line you wrote.'),
    h('p', { class: 'muted small memory-status' },
      [last ? `Updated ${ago(last)}` : 'Not changed yet', today ? `${today} ${today === 1 ? 'change' : 'changes'} today` : null].filter(Boolean).join(' · '),
      ' · ', h('a', { href: '#/settings/memory-history' }, 'History')),
    editing ? editForm(s) : h('div', { class: 'card stack memory-doc' },
      sectionsOf(doc, s.vocabulary).map(sectionBlock),
      h('div', { class: 'memory-size' },
        h('progress', { max: String(MAX_DOC_CHARS), value: String(Math.min(used, MAX_DOC_CHARS)), 'aria-label': 'How full Memory is' }),
        h('span', { class: 'muted small' }, `${used.toLocaleString()} of ${MAX_DOC_CHARS.toLocaleString()} characters${s.memoryKeep ? ' · tidied once a day' : ''}`))),
    editing ? null : h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn', data: { action: 'memory-edit', mode: 'edit' } }, 'Edit'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'memory-copy' } }, 'Copy all'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'memory-share' } }, 'Share')),
    live.length ? h('section', { class: 'stack', 'aria-labelledby': 'memory-recent' },
      h('h2', { class: 'set-group__title', id: 'memory-recent' }, 'Recent changes'),
      h('div', { class: 'card memory-changes' }, live.slice(-8).reverse().map(changeLine))) : null,
    group(null,
      switchRow('memoryKeep', '✨', 'Mullo keeps this up to date',
        !s.learn ? 'Off while “Mullo learns from your corrections” is off'
          : s.memoryKeep ? 'What your notes teach goes in by itself, each with Undo' : 'Off: what a note teaches waits for your Keep', s.memoryKeep, { disabled: !s.learn }),
      claudeReadsReady() ? switchRow('memoryClaude', '🔗', 'Connected apps can read it',
        s.memoryClaude ? 'Mullo in Claude or ChatGPT may read this page (never change it)' : 'Off: connected apps can’t read your Memory', s.memoryClaude) : null,
      switchRow('learn', '🧠', 'Mullo learns from your corrections',
        s.learn ? 'Summaries, Ask and Teach read this page' : 'Off: nothing is learned, and this page isn’t used', s.learn)),
    group('Fill it',
      linkRow('#/settings/memory-import', '📥', 'Import from another AI', 'ChatGPT, Gemini or Claude: copy a prompt, paste the answer'),
      linkRow('#/settings/memory-build', '🗂️', 'Build from my notes', 'Reads your notes’ summaries once and suggests lines')));
}

export function memoryImportPage() {
  const rows = importing.rows;
  const ticked = rows ? rows.filter((r) => r.ticked).length : 0;
  const tick = (r) => h('label', { class: 'memory-pick' },
    h('input', { type: 'checkbox', checked: r.ticked, data: { action: 'memory-import-tick', i: String(r.i) } }),
    userText('span', r.text), r.already ? h('span', { class: 'muted small' }, ' (already in Memory)') : null);
  const groups = rows ? [...LINE_SECTIONS, 'names'].map((key) => {
    const mine = rows.filter((r) => r.section === key && !r.private);
    return mine.length ? h('div', { class: 'stack memory-pick-group' }, h('h3', { class: 'memory-section__title' }, key === 'names' ? 'Names & words' : SECTION_TITLE[key]), mine.map(tick)) : null;
  }) : [];
  const kept = rows ? rows.filter((r) => r.private) : [];
  return subpage('Import from another AI',
    h('p', { class: 'small' }, '1. Copy this prompt into ChatGPT, Gemini or Claude. 2. Paste its answer below. 3. Tick what goes into your Memory.'),
    h('div', { class: 'card stack' },
      h('p', { class: 'memory-prompt' }, IMPORT_PROMPT),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', data: { action: 'memory-import-prompt' } }, 'Copy prompt'))),
    h('form', { class: 'card stack', data: { action: 'memory-import-sort' } },
      h('label', { class: 'stack' }, h('span', { class: 'small' }, 'Its answer'),
        h('textarea', { name: 'answer', rows: '8', dir: 'auto', value: importing.text, placeholder: 'Paste the answer here', 'aria-label': 'The other AI’s answer' })),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'memory-import-paste' } }, 'Paste'),
        h('button', { type: 'submit', class: 'btn', disabled: importing.busy }, importing.busy ? 'Sorting…' : 'Sort into my Memory'))),
    rows ? h('div', { class: 'card stack' },
      h('p', { class: 'memory-op' }, rows.length ? `Mullo sorted ${rows.length} ${rows.length === 1 ? 'line' : 'lines'} into your Memory` : 'No lines found in that answer'),
      groups,
      kept.length ? h('div', { class: 'stack memory-private' }, h('h3', { class: 'memory-section__title' }, 'Left unticked: private'),
        h('p', { class: 'muted small' }, 'Health, money, beliefs and other private things stay out unless you tick them.'), kept.map(tick)) : null,
      h('button', { type: 'button', class: 'btn', disabled: !ticked, data: { action: 'memory-import-add' } }, `Add ${ticked} ${ticked === 1 ? 'line' : 'lines'} to Memory`)) : null,
    h('p', { class: 'muted small' }, 'Export works the other way: Copy all or Share on the Memory page gives the whole page as text, made on this device.'));
}

export function memoryBuildPage() {
  const p = building.preview;
  return subpage('Build from my notes',
    h('p', { class: 'small' }, `Mullo reads the summaries of your notes (never the recordings or transcripts), ${BUILD_NOTES} at a time, up to ${BUILD_NOTES * BUILD_BATCHES} notes, and suggests lines for your Memory. You see them first; nothing is saved until you say so.`),
    building.error ? h('p', { class: 'notice' }, building.error) : null,
    !p ? h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn', disabled: building.busy, data: { action: 'memory-build-start' } }, building.busy ? 'Reading your notes…' : 'Start'),
      building.progress ? h('span', { class: 'muted small', 'data-say': '1' }, `${building.progress.read} of ${building.progress.of} notes read · ${building.progress.found} lines found`) : null) : null,
    p ? h('div', { class: 'card stack' },
      h('p', { class: 'memory-op' }, p.adds.length ? `${p.adds.length} ${p.adds.length === 1 ? 'line' : 'lines'} from ${p.read} notes` : `Nothing new in ${p.read} notes`),
      p.stopped ? h('p', { class: 'muted small' }, `Stopped early: ${p.stopped}`) : null,
      LINE_SECTIONS.map((key) => {
        const mine = p.adds.map((a, i) => ({ ...a, i })).filter((a) => a.section === key);
        return mine.length ? h('div', { class: 'stack memory-pick-group' }, h('h3', { class: 'memory-section__title' }, SECTION_TITLE[key]),
          mine.map((a) => h('label', { class: 'memory-pick' },
            h('input', { type: 'checkbox', checked: building.ticked.has(a.i), data: { action: 'memory-build-tick', i: String(a.i) } }), userText('span', a.text)))) : null;
      }),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', disabled: !building.ticked.size, data: { action: 'memory-build-save' } }, `Save ${building.ticked.size} ${building.ticked.size === 1 ? 'line' : 'lines'}`),
        h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'memory-build-drop' } }, 'Discard'))) : null);
}

export function memoryHistoryPage() {
  const versions = [...memoryVersions()].reverse();
  return subpage('History',
    h('p', { class: 'small' }, 'Your Memory as it was before each of its last changes on this device. Restore puts one back; that is a change too, with Undo.'),
    versions.length ? h('div', { class: 'card memory-changes' }, versions.map((v) => h('div', { class: 'memory-change' },
      h('p', { class: 'memory-change__text' }, `${v.lines.length} ${v.lines.length === 1 ? 'line' : 'lines'} · ${ago(v.at) ?? ''}`),
      h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'memory-restore', at: v.at } }, 'Restore'))))
      : h('p', { class: 'muted small' }, 'No earlier versions yet.'));
}

export const actions = {
  'memory-edit'(el) { editing = el.dataset.mode === 'edit'; ctx.refresh({ force: true }); },
  'memory-save'(form) {
    const data = new FormData(form);
    const s = getSettings();
    const texts = Object.fromEntries(LINE_SECTIONS.map((k) => [k, String(data.get(k) ?? '')]));
    const { doc, change } = editSections(s.memoryDoc, texts, { at: new Date().toISOString() });
    const vocabulary = parseVocabulary(String(data.get('names') ?? ''));
    updateSettings({ ...(change ? { memoryDoc: doc } : {}), vocabulary });
    editing = false;
    ctx.toast('Memory saved');
    ctx.refresh({ force: true });
  },
  'memory-undo'(el) {
    const r = undoMemoryChange(el.dataset.change);
    ctx.toast(r === 'undone' ? 'Undone' : 'That change is already gone', { error: r !== 'undone' });
    ctx.refresh({ force: true });
  },
  async 'memory-copy'() { ctx.toast((await copyText(exportText())) ? 'Memory copied' : 'Couldn’t copy', { error: false }); },
  async 'memory-share'() {
    const r = await shareText('My Mullo Memory', exportText());
    if (r === 'copied') ctx.toast('Memory copied');
  },
  async 'memory-import-prompt'() { ctx.toast((await copyText(IMPORT_PROMPT)) ? 'Prompt copied' : 'Couldn’t copy'); },
  async 'memory-import-paste'() {
    try {
      importing.text = await navigator.clipboard.readText();
    } catch {
      ctx.toast('Paste the answer into the box', { error: true });
    }
    ctx.refresh({ force: true });
  },
  async 'memory-import-sort'(form) {
    importing.text = String(new FormData(form).get('answer') ?? '');
    importing.busy = true;
    ctx.refresh({ force: true });
    try {
      Object.assign(importing, await sortImport(importing.text));
    } catch (err) {
      ctx.toast(err.message, { error: true });
    } finally {
      importing.busy = false;
      ctx.refresh({ force: true });
    }
  },
  'memory-import-tick'(el) {
    const r = importing.rows?.find((x) => String(x.i) === el.dataset.i);
    if (r) r.ticked = el.checked;
    ctx.refresh({ force: true });
  },
  'memory-import-add'() {
    const { added, left } = addImport((importing.rows ?? []).filter((r) => r.ticked));
    ctx.toast(left ? `Added ${added} - ${left} didn’t fit or stay private` : `Added ${added} to Memory`);
    Object.assign(importing, { text: '', rows: null, sortedBy: null });
    location.hash = '#/settings/memory';
  },
  async 'memory-build-start'() {
    building.busy = true;
    building.error = null;
    ctx.refresh({ force: true });
    try {
      const p = await buildFromNotes({ onProgress: (x) => { building.progress = x; ctx.refresh(); } });
      building.preview = p;
      building.ticked = new Set(p.adds.map((_, i) => i));
    } catch (err) {
      building.error = err.message;
    } finally {
      building.busy = false;
      ctx.refresh({ force: true });
    }
  },
  'memory-build-tick'(el) {
    const i = Number(el.dataset.i);
    if (el.checked) building.ticked.add(i); else building.ticked.delete(i);
    ctx.refresh({ force: true });
  },
  'memory-build-save'() {
    const adds = (building.preview?.adds ?? []).filter((_, i) => building.ticked.has(i));
    const { added, left } = saveBuild(adds);
    ctx.toast(left ? `Saved ${added} - ${left} didn’t fit` : `Saved ${added} to Memory`);
    Object.assign(building, { preview: null, progress: null, ticked: new Set() });
    location.hash = '#/settings/memory';
  },
  'memory-build-drop'() { Object.assign(building, { preview: null, progress: null, ticked: new Set() }); ctx.refresh({ force: true }); },
  'memory-restore'(el) {
    const v = memoryVersions().find((x) => x.at === el.dataset.at);
    if (!v) return;
    const d = getSettings().memoryDoc;
    const lines = cleanDoc({ lines: v.lines }).lines;
    const change = { id: newId(), kind: 'edit', at: new Date().toISOString(), by: 'you', before: d.lines, after: lines };
    updateSettings({ memoryDoc: { ...d, lines, changes: [...d.changes, change] } });
    ctx.toast('Restored - Undo is in Recent changes');
    location.hash = '#/settings/memory';
  },
};
