import { h, userText } from './dom.js';
import { ctx } from './context.js';
import { mark, take, leaveThen } from './motion.js';
import { listFolders, createFolder, renameFolder, deleteFolder, setTagHints, tagHintsOn, MAX_TAG_CHARS, MAX_TAG_ABOUT } from '../domain/folders.js';
import { listRecordings, tagRecordings } from '../domain/recordings.js';
import { openLayer, closeLayer } from './back-layer.js';

let target = null;
let after = null;
let editing = false;
let error = null;
let byKey = false;
export function openTagSheet(ids, { then = null, byKey: keys = false } = {}) {
  if (!ids?.length) return;
  target = [...ids];
  after = then;
  byKey = keys;
  editing = false;
  error = null;
  mark('tag-sheet');
  openLayer(shut);
  ctx.refresh({ force: true });
}

export const tagSheetOpen = () => target !== null;

function shut() {
  target = null;
  byKey = false;
  after = null;
  editing = false;
  error = null;
  ctx.refresh({ force: true });
}

function close() {
  leaveThen('.tag-sheet, .tag-sheet-backdrop', () => { shut(); closeLayer(shut); });
}

export async function tagSheet() {
  if (!target) return null;
  const [tags, recordings] = await Promise.all([listFolders(), listRecordings()]);
  const count = new Map();
  for (const r of recordings) if (r.folder_id) count.set(r.folder_id, (count.get(r.folder_id) ?? 0) + 1);
  const picked = recordings.filter((r) => target.includes(r.id));
  if (!picked.length) { target = null; return null; }
  if (!tags.length) editing = false;
  const shared = new Set(picked.map((r) => (tags.some((t) => t.id === r.folder_id) ? r.folder_id : null)));
  const current = shared.size === 1 ? [...shared][0] : undefined;
  const n = picked.length;
  const title = n === 1 ? 'Tag' : `Tag ${n} notes`;
  const entering = take('tag-sheet');

  const pickRow = (id, label, extra) => h('button', {
    type: 'button', class: ['tag-sheet__row', current === id && 'is-current'],
    'aria-pressed': String(current === id), data: { action: 'tag-pick', tag: id ?? '', label: id ? label : null },
  }, userText('span', label, { class: 'tag-sheet__name' }),
  extra ? h('span', { class: 'muted small' }, extra) : null,
  h('span', { class: 'tag-sheet__tick', 'aria-hidden': 'true' }, current === id ? '✓' : ''));

  const hintFields = (t) => h('div', { class: 'tag-sheet__hints' },
    h('input', {
      id: `sheet-words-${t.id}`, class: 'tag-sheet__hint', value: (t.words ?? []).join(', '), dir: 'auto', maxlength: 300, autocomplete: 'off',
      placeholder: 'Words that belong here, with commas', 'aria-label': `Words that belong in ${t.label}, separated by commas`,
      data: { action: 'tag-hints', on: 'change', id: t.id },
    }),
    h('input', {
      id: `sheet-about-${t.id}`, class: 'tag-sheet__hint', value: t.about ?? '', dir: 'auto', maxlength: MAX_TAG_ABOUT, autocomplete: 'off',
      placeholder: 'What goes here', 'aria-label': `What goes in ${t.label}`,
      data: { action: 'tag-hints', on: 'change', id: t.id },
    }));
  const editRow = (t) => h('div', { class: 'tag-sheet__row tag-sheet__row--edit' },
    h('input', {
      class: 'tag-sheet__input', value: t.label, dir: 'auto', maxlength: MAX_TAG_CHARS, 'aria-label': `Rename ${t.label}`,
      data: { action: 'tag-rename', on: 'change', id: t.id, stamp: t.updated_at },
    }),
    h('button', { type: 'button', class: 'btn btn--small btn--ghost btn--danger', 'aria-label': `Delete ${t.label}`, data: { action: 'tag-delete', id: t.id } }, 'Delete'));

  return [
    h('button', { type: 'button', class: ['tag-sheet-backdrop', entering && 'is-entering'], 'aria-label': 'Close', data: { action: 'tag-sheet-close' } }),
    h('div', { class: ['tag-sheet', 'stack', entering && 'is-entering'], role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'row tag-sheet__head' },
        h('h2', { class: 'tag-sheet__title' }, editing ? 'Edit tags' : title),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', data: { action: 'tag-sheet-close' } }, '✕')),
      error ? h('p', { class: 'notice notice--alert', role: 'alert' }, error) : null,
      editing
        ? h('div', { class: 'tag-sheet__list' },
          h('p', { class: 'tag-sheet__beta small' }, h('span', { class: 'tag-sheet__beta-mark' }, 'Beta'),
            tagHintsOn() ? ' Mullo AI suggests tags from these' : ' Suggestions need Mullo AI’s “Connects your notes”'),
          tags.map((t) => h('div', { class: 'tag-sheet__group' }, editRow(t), hintFields(t))))
        : h('div', { class: 'tag-sheet__list' },
          tags.map((t) => pickRow(t.id, t.label, count.get(t.id) ? String(count.get(t.id)) : null)),
          pickRow(null, 'No tag')),
      editing ? null : h('form', { class: 'row tag-sheet__new', data: { action: 'tag-new' } },
        h('input', {
          id: 'tag-new-name', class: 'tag-sheet__input', dir: 'auto', maxlength: MAX_TAG_CHARS,
          placeholder: byKey ? 'Type a tag' : 'New tag', 'aria-label': byKey ? 'Find or make a tag' : 'New tag', autocomplete: 'off',
          autofocus: byKey, data: byKey ? { action: 'tag-narrow', on: 'input' } : undefined,
        }),
        h('button', { type: 'submit', class: 'btn' }, 'Add')),
      tags.length
        ? h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'tag-edit' } }, editing ? 'Done' : 'Edit tags')
        : null),
  ];
}

async function apply(tagId, label = null) {
  const ids = target;
  const then = after;
  const res = await tagRecordings(ids, tagId);
  close();
  then?.();
  if (res.failed) ctx.toast(`${res.failed} changed meanwhile and kept their tag`, { error: true });
  else if (ids.length > 1 && res.tagged) {
    const notes = `${res.tagged} note${res.tagged === 1 ? '' : 's'}`;
    ctx.toast(tagId ? `Tagged ${notes} ${label} - undo from Activity` : `Took the tag off ${notes} - undo from Activity`);
  }
}

export const actions = {
  'tag-sheet-close'() { close(); },
  'tag-edit'() { editing = !editing; error = null; ctx.refresh({ force: true }); },
  async 'tag-hints'(input) {
    const t = (await listFolders()).find((x) => x.id === input.dataset.id);
    if (!t) return;
    const res = await setTagHints(t, {
      words: document.getElementById(`sheet-words-${t.id}`)?.value ?? '',
      about: document.getElementById(`sheet-about-${t.id}`)?.value ?? '',
    });
    error = res?.ok ? null : 'It was changed elsewhere - try again.';
    ctx.refresh({ force: true });
  },

  async 'tag-pick'(el) {
    if (!target) return;
    await apply(el.dataset.tag || null, el.dataset.label || null);
  },

  'tag-narrow'(el) {
    const typed = el.value.trim().toLowerCase();
    const rows = [...(el.closest('.tag-sheet')?.querySelectorAll('.tag-sheet__row[data-action="tag-pick"][data-tag]:not([data-tag=""])') ?? [])];
    let first = true;
    for (const row of rows) {
      const match = !typed || row.querySelector('.tag-sheet__name')?.textContent.toLowerCase().includes(typed);
      row.hidden = !match;
      row.classList.toggle('is-next', Boolean(match && typed && first));
      if (match) first = false;
    }
  },

  async 'tag-new'(el) {
    if (!target) return;
    const input = el.querySelector('#tag-new-name');
    const next = byKey && input?.value.trim() ? el.closest('.tag-sheet')?.querySelector('.tag-sheet__row.is-next') : null;
    if (next) { await apply(next.dataset.tag, next.dataset.label); return; }
    const res = await createFolder(input?.value ?? '');
    if (!res.ok) { error = res.error; ctx.refresh({ force: true }); return; }
    await apply(res.row.id, res.row.label);
  },

  async 'tag-rename'(el) {
    const tag = (await listFolders()).find((t) => t.id === el.dataset.id);
    if (!tag || el.value.trim() === tag.label) return;
    const res = await renameFolder({ ...tag, updated_at: el.dataset.stamp }, el.value);
    error = res.ok ? null : (res.error ?? 'It was changed elsewhere - try again.');
    ctx.refresh({ force: true });
  },

  async 'tag-delete'(el) {
    const tag = (await listFolders()).find((t) => t.id === el.dataset.id);
    if (!tag) return;
    const res = await deleteFolder(tag);
    if (!res.ok) { error = 'It was changed elsewhere - try again.'; ctx.refresh({ force: true }); return; }
    error = null;
    ctx.toast(`Deleted "${tag.label}" - its notes show no tag. Restore it from Activity.`);
    ctx.refresh({ force: true });
  },
};
