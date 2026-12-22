import { h, userText } from './dom.js';
import { ctx } from './context.js';
import { listFolders, createFolder, renameFolder, deleteFolder, setTagHints, tagHintsOn, inTag, tagCounts, taskTagCounts, taskTagOf, taskTagFor, UNTAGGED, MAX_TAG_CHARS, MAX_TAG_ABOUT } from '../domain/folders.js';
import { getRecording, listRecordings, tagRecordings } from '../domain/recordings.js';
import { getAction, setActionDue, setActionTime, setActionTag, listedActions } from '../domain/actions.js';
import { addDays, relativeDay } from '../core/dates.js';
import { openTagSheet, tagSheetOpen } from './tag-sheet.js';
import { hideToast } from './toast.js';
import { cascadeNext } from './flourish.js';
import { knownPlan } from '../core/ai-plan.js';
import { mulloAccount } from '../core/account.js';

export { UNTAGGED };

export function desktopTagsOn() {
  try { return Boolean(knownPlan(mulloAccount()?.user?.()?.id)?.tags); } catch { return false; }
}
export const followedTag = () => (desktopTagsOn() ? chosenTag() : null);

let filter = 'all';
export const libraryFilter = () => filter;
export function setLibraryFilter(value) { filter = value || 'all'; }
export function chosenTag() { return filter.startsWith('tag:') ? filter.slice(4) : null; }
export function chooseTag(tag) { filter = tag ? `tag:${tag}` : 'all'; }

export function tagScope(tags) {
  const live = new Set(tags.map((t) => t.id));
  let tag = chosenTag();
  if (tag && tag !== UNTAGGED && !live.has(tag)) { filter = 'all'; tag = null; }
  const label = !tag ? null : tag === UNTAGGED ? 'Untagged' : tags.find((t) => t.id === tag).label;
  return { tag, label, live, has: (folderId) => inTag(folderId, tag, live) };
}

export async function askTagWords() {
  if (!followedTag()) return null;
  const { tag, label } = tagScope(await listFolders());
  return !tag ? null : tag === UNTAGGED ? 'untagged notes' : label;
}

const typing = (el) => Boolean(el?.closest?.('input, textarea, select, [contenteditable="true"]'));
export function tagKey(event, { screen, params = {}, wide = false } = {}) {
  if (event.key !== 't' && event.key !== 'T') return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || typing(event.target)) return false;
  if (!wide || screen !== 'library' || !desktopTagsOn() || tagSheetOpen() || document.querySelector('[aria-modal="true"]')) return false;
  const ticked = selection.ids();
  const ids = ticked.length ? ticked : params.open ? [params.open] : [];
  if (!ids.length) return false;
  openTagSheet(ids, { then: ticked.length ? () => selection.end() : null, byKey: true });
  return true;
}

let selection = { ids: () => [], end: () => {} };
export function useSelection(s) { selection = s; }

let adding = false;
let editing = false;
let editFocus = false;
let drawn = null;
let counting = { screen: 'library', status: 'open' };
export async function drawSideTags(next = null) {
  if (next) counting = { screen: next.screen, status: next.status ?? 'open' };
  const box = typeof document !== 'undefined' ? document.getElementById('side-tags') : null;
  if (!box) return;
  const on = desktopTagsOn();
  if (on) document.documentElement.dataset.deskTags = ''; else delete document.documentElement.dataset.deskTags;
  if (!on) { if (drawn !== 'off') { box.hidden = true; box.replaceChildren(); drawn = 'off'; } return; }
  const onTasks = counting.screen === 'actions';
  const [tags, recordings, actions] = await Promise.all([listFolders(), listRecordings(), listedActions()]);
  const { tag, live } = tagScope(tags);
  const count = onTasks ? taskTagCounts(actions, recordings, live, counting.status) : tagCounts(recordings, live, actions);
  const what = onTasks ? (counting.status === 'done' ? ['done', 'done'] : ['to do', 'to do']) : ['note', 'notes'];
  const countWords = (n) => `${n} ${n === 1 ? what[0] : what[1]}`;
  const rows = [...tags.map((t) => [t.id, t.label]), [UNTAGGED, 'Untagged']];
  const note = lastDrop?.words ?? null;
  const canUndo = Boolean(lastDrop && !lastDrop.noUndo);
  const key = JSON.stringify([tag, tags.map((t) => [t.id, t.label, t.updated_at]), [...count], what, note, adding, editing]);
  if (key === drawn) return;
  drawn = key;
  box.hidden = false;
  const tools = [
    adding
      ? h('form', { class: 'side-tag side-tag--new', data: { action: 'side-tags-new' } },
        h('span', { class: 'side-tag__plus', 'aria-hidden': 'true' }, '+'),
        h('input', { id: 'side-tag-new', class: 'side-tag__input', dir: 'auto', maxlength: MAX_TAG_CHARS, autocomplete: 'off', placeholder: 'Tag name', 'aria-label': 'New tag name' }))
      : h('button', { type: 'button', class: 'side-tag side-tag--tool', data: { action: 'side-tags-add' } }, h('span', { class: 'side-tag__plus', 'aria-hidden': 'true' }, '+'), h('span', { class: 'side-tag__name' }, 'New tag')),
    tags.length ? h('button', { type: 'button', class: 'side-tag side-tag--tool', 'aria-pressed': String(editing), data: { action: editing ? 'side-tags-finish' : 'side-tags-edit' } }, h('span', { class: 'side-tag__plus', 'aria-hidden': 'true' }), h('span', { class: 'side-tag__name' }, editing ? 'Finish' : 'Edit tags')) : null,
  ];
  const editRow = (t) => h('div', { class: 'side-tag side-tag--edit' },
    h('span', { class: 'side-tag__dot', 'aria-hidden': 'true' }),
    h('input', {
      class: 'side-tag__input', value: t.label, dir: 'auto', maxlength: MAX_TAG_CHARS, autocomplete: 'off', 'aria-label': `Rename ${t.label}`,
      data: { action: 'side-tag-rename', on: 'change', id: t.id, stamp: t.updated_at },
    }),
    h('button', { type: 'button', class: 'side-tag__del', 'aria-label': `Delete ${t.label}`, title: 'Delete', data: { action: 'side-tag-delete', id: t.id } }, '×'));
  const hintRows = (t) => h('div', { class: 'side-tag-hints' },
    h('input', {
      id: `tag-words-${t.id}`, class: 'side-tag__hint-input', value: (t.words ?? []).join(', '), dir: 'auto', maxlength: 300, autocomplete: 'off',
      placeholder: 'Words that belong here, with commas', 'aria-label': `Words that belong in ${t.label}, separated by commas`,
      data: { action: 'side-tag-hints', on: 'change', id: t.id },
    }),
    h('input', {
      id: `tag-about-${t.id}`, class: 'side-tag__hint-input', value: t.about ?? '', dir: 'auto', maxlength: MAX_TAG_ABOUT, autocomplete: 'off',
      placeholder: 'What goes here', 'aria-label': `What goes in ${t.label}`,
      data: { action: 'side-tag-hints', on: 'change', id: t.id },
    }));
  const beta = h('p', { class: 'side-tag-beta' }, h('span', { class: 'side-tag-beta__mark' }, 'Beta'),
    tagHintsOn() ? ' Mullo AI suggests tags from these' : ' Suggestions need Mullo AI’s “Connects your notes”');
  if (editing) box.replaceChildren(beta, ...tags.map((t) => h('div', { class: 'side-tag-group' }, editRow(t), hintRows(t))), ...tools.filter(Boolean));
  else box.replaceChildren(...(tags.length ? rows.map(([id, label]) => h('button', {
    type: 'button', class: ['side-tag', id === UNTAGGED && 'side-tag--none', tag === id && 'is-on'],
    'aria-pressed': String(tag === id), 'aria-label': `${label}, ${countWords(count.get(id))}`,
    data: { action: 'side-tag', tag: id, dropTag: id },
  }, h('span', { class: 'side-tag__dot', 'aria-hidden': 'true' }),
  userText('span', label, { class: 'side-tag__name' }),
  h('span', { class: 'side-tag__n', 'aria-hidden': 'true', data: { count: `side-${id}` } }, onTasks && !count.get(id) ? '' : String(count.get(id))))) : []), ...tools.filter(Boolean));
  if (adding) document.getElementById('side-tag-new')?.focus();
  else if (editing && editFocus) { box.querySelector('.side-tag__input')?.focus(); editFocus = false; }
  document.getElementById('side-undo')?.replaceChildren(...(note ? [userText('span', note, { class: 'side-undo__text', title: note }),
    canUndo ? h('button', { type: 'button', class: 'side-undo__btn', data: { action: 'side-tag-undo' } }, 'Undo') : null].filter(Boolean) : []));
}

let lastDrop = null;
let undoTimer = null;
const UNDO_MS = 8000;

export async function tagNotes(ids, tag) {
  const tags = await listFolders();
  const before = new Map();
  for (const id of ids) {
    const rec = await getRecording(id);
    if (rec) before.set(id, rec.folder_id ?? null);
  }
  const tagId = tag === UNTAGGED ? null : tag;
  const label = tagId ? tags.find((t) => t.id === tagId)?.label : null;
  if (tagId && !label) return;
  const res = await tagRecordings(ids, tagId);
  selection.end();
  ctx.refresh({ force: true });
  if (res.failed) { ctx.toast(`${res.failed} changed meanwhile and kept their tag`, { error: true }); return; }
  if (!res.tagged) return;
  const notes = `${res.tagged} note${res.tagged === 1 ? '' : 's'}`;
  showUndo(tagId ? `Tagged ${notes} ${label}` : `Took the tag off ${notes}`, { before });
}

function showUndo(words, undo) {
  lastDrop = { ...undo, words };
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { lastDrop = null; drawSideTags().catch(() => {}); }, UNDO_MS);
  drawSideTags().catch(() => {});
  if (!undoLineShows()) ctx.toast(words, lastDrop.noUndo ? {} : { action: { label: 'Undo', name: 'side-tag-undo' } });
}
function undoLineShows() {
  const slot = typeof document !== 'undefined' ? document.getElementById('side-undo') : null;
  return Boolean(slot) && getComputedStyle(slot).display !== 'none';
}

let draggingTask = null;
export function dayDropBar(today) {
  const days = [0, 1, 2, 3, 4, 5, 6].map((n) => addDays(today, n));
  const chip = (value, label) => h('div', { class: 'day-drop__day', data: { dropDay: value } }, label);
  return h('div', { class: 'day-drop', 'aria-hidden': 'true' },
    h('span', { class: 'day-drop__hint' }, 'Drop on a day'),
    days.map((d) => chip(d, relativeDay(d, today))), chip('none', 'No date'));
}
function startTask(event, row) {
  draggingTask = row.dataset.dragTask;
  event.dataTransfer?.setData(DRAG_TYPE, draggingTask);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  if (event.dataTransfer?.setDragImage) {
    const ghost = userText('div', row.dataset.dragTitle || '1 to do', { class: 'drag-count' });
    document.body.append(ghost);
    event.dataTransfer.setDragImage(ghost, 12, 12);
    setTimeout(() => ghost.remove(), 0);
  }
  document.documentElement.dataset.dragging = 'task';
}
function overDay(event) {
  const target = event.target?.closest?.('[data-drop-day]');
  for (const el of document.querySelectorAll('.day-drop__day.is-drop')) if (el !== target) el.classList.remove('is-drop');
  if (!target) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  target.classList.add('is-drop');
}
export function dropTagsPanel(tags) {
  const rows = [...tags.map((t) => [t.id, t.label]), [UNTAGGED, 'Untagged']];
  return h('div', { class: 'drop-tags', 'aria-hidden': 'true' },
    h('span', { class: 'drop-tags__hint' }, 'Drop on a tag'),
    rows.map(([id, label]) => h('div', { class: ['drop-tag', id === UNTAGGED && 'drop-tag--none'], data: { dropTag: id } },
      h('span', { class: 'drop-tag__dot', 'aria-hidden': 'true' }),
      userText('span', label, { class: 'drop-tag__name' }))));
}

async function dropOnDay(event) {
  const target = event.target?.closest?.('[data-drop-day]');
  const id = draggingTask;
  drag.end();
  if (!target || !id) return;
  event.preventDefault();
  const action = await getAction(id);
  if (!action) return;
  const day = target.dataset.dropDay === 'none' ? null : target.dataset.dropDay;
  if ((action.due_date ?? null) === day) return;
  const res = await setActionDue(action, day);
  ctx.refresh({ force: true });
  if (!res?.ok) { ctx.toast(res?.error ?? 'It changed meanwhile - try again.', { error: true }); return; }
  showUndo(day ? `Moved to ${relativeDay(day)}` : 'Date taken off', { task: id, due: action.due_date ?? null, time: action.due_time ?? null });
}

export function taskTagWords(label, noteLabel) {
  const to = label ? `To-do moved to ${label}.` : 'To-do moved to Untagged.';
  return `${to} ${noteLabel ? `The note stays in ${noteLabel}.` : 'The note stays untagged.'}`;
}
export function taskDrop(action, rec, tag, tags) {
  const live = new Set(tags.map((t) => t.id));
  const labelOf = (id) => tags.find((t) => t.id === id)?.label ?? null;
  if (tag !== UNTAGGED && !live.has(tag)) return null;
  const noteTag = rec?.folder_id ?? null;
  const now = taskTagOf(action, noteTag, live);
  if ((now ?? UNTAGGED) === tag) return null;
  const keep = taskTagFor(noteTag, tag, live);
  const noteLabel = live.has(noteTag) ? labelOf(noteTag) : null;
  const words = keep === null
    ? `To-do back with its note${noteLabel ? ` in ${noteLabel}` : ', untagged'}.`
    : taskTagWords(tag === UNTAGGED ? null : labelOf(tag), noteLabel);
  return { tag: keep, words };
}
export async function dropTaskOnTag(id, tag) {
  const action = await getAction(id);
  if (!action) return;
  const [rec, tags] = await Promise.all([action.recording_id ? getRecording(action.recording_id) : null, listFolders()]);
  const change = taskDrop(action, rec, tag, tags);
  if (!change) return;
  const res = await setActionTag(action, change.tag);
  ctx.refresh({ force: true });
  if (!res?.ok) { ctx.toast('That to-do changed meanwhile - try again.', { error: true }); return; }
  showUndo(change.words, { taskTag: id, tag: action.folder_id ?? null });
}

let dragging = null;
const DRAG_TYPE = 'application/x-mullo-notes';

export const drag = {
  start(event) {
    const row = event.target?.closest?.('[data-drag-task]');
    if (row) { startTask(event, row); return; }
    const card = event.target?.closest?.('[data-drag-note]');
    if (!card) return;
    const own = card.dataset.dragNote.split(' ').filter(Boolean);
    const ticked = selection.ids();
    dragging = own.some((id) => ticked.includes(id)) ? [...new Set([...ticked, ...own])] : own;
    event.dataTransfer?.setData(DRAG_TYPE, dragging.join(' '));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    if (event.dataTransfer?.setDragImage) {
      const ghost = dragging.length > 1 ? h('div', { class: 'drag-count' }, `${dragging.length} notes`)
        : userText('div', card.dataset.dragTitle || '1 note', { class: 'drag-count' });
      document.body.append(ghost);
      event.dataTransfer.setDragImage(ghost, 12, 12);
      setTimeout(() => ghost.remove(), 0);
    }
    document.documentElement.dataset.dragging = 'notes';
  },
  over(event) {
    if (draggingTask && !event.target?.closest?.('[data-drop-tag]')) { overDay(event); return; }
    if (!dragging && !draggingTask) return;
    const target = event.target?.closest?.('[data-drop-tag]');
    for (const el of document.querySelectorAll('[data-drop-tag].is-drop')) if (el !== target) el.classList.remove('is-drop');
    if (!target) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    target.classList.add('is-drop');
  },
  leave(event) {
    const day = event.target?.closest?.('[data-drop-day]');
    if (day && !day.contains(event.relatedTarget)) day.classList.remove('is-drop');
    const target = event.target?.closest?.('[data-drop-tag]');
    if (target && !target.contains(event.relatedTarget)) target.classList.remove('is-drop');
  },
  async drop(event) {
    const target = event.target?.closest?.('[data-drop-tag]');
    if (draggingTask && target) {
      const id = draggingTask;
      drag.end();
      event.preventDefault();
      await dropTaskOnTag(id, target.dataset.dropTag);
      return;
    }
    if (draggingTask) { await dropOnDay(event); return; }
    const ids = dragging;
    drag.end();
    if (!target || !ids?.length) return;
    event.preventDefault();
    await tagNotes(ids, target.dataset.dropTag);
  },
  end() {
    dragging = null;
    draggingTask = null;
    for (const el of document.querySelectorAll('.day-drop__day.is-drop')) el.classList.remove('is-drop');
    delete document.documentElement.dataset.dragging;
    for (const el of document.querySelectorAll('[data-drop-tag].is-drop')) el.classList.remove('is-drop');
  },
};

export function newTagKey(event) {
  if (editing && event.key === 'Escape' && event.target?.closest?.('#side-tags')) { actions['side-tags-finish'](); return true; }
  if (!adding || event.key !== 'Escape' || event.target?.id !== 'side-tag-new') return false;
  adding = false;
  drawSideTags().catch(() => {});
  return true;
}
export function leaveNewTag(target) {
  if (!adding || target?.closest?.('.side-tag--new')) return;
  if (document.getElementById('side-tag-new')?.value.trim()) return;
  adding = false;
  drawSideTags().catch(() => {});
}

export function navClicked(tab) {
  if ((tab === 'library' || tab === 'actions') && desktopTagsOn() && chosenTag()) { chooseTag(null); drawSideTags().catch(() => {}); }
}

async function renameTag(input) {
  const t = (await listFolders()).find((x) => x.id === input.dataset.id);
  const name = input.value.trim();
  if (!t || !name || name === t.label) { if (t && !name) input.value = t.label; return false; }
  const res = await renameFolder({ ...t, updated_at: input.dataset.stamp }, name);
  if (!res?.ok) { ctx.toast(res?.error ?? 'It was changed elsewhere - try again.', { error: true }); input.value = t.label; return false; }
  return true;
}

export const actions = {
  'side-tags-add'() { adding = true; drawSideTags().catch(() => {}); },
  async 'side-tags-new'(form) {
    const input = form.querySelector('#side-tag-new');
    const name = input?.value.trim() ?? '';
    if (!name) { adding = false; drawSideTags().catch(() => {}); return; }
    const res = await createFolder(name);
    if (!res.ok) { ctx.toast(res.error, { error: true }); input?.focus(); return; }
    adding = false;
    ctx.refresh({ force: true });
    drawSideTags().catch(() => {});
  },
  'side-tags-edit'() { editing = true; adding = false; editFocus = true; drawSideTags().catch(() => {}); },
  async 'side-tags-finish'() {
    for (const input of document.querySelectorAll('#side-tags .side-tag--edit .side-tag__input')) await renameTag(input);
    editing = false;
    ctx.refresh({ force: true });
    drawSideTags().catch(() => {});
  },
  async 'side-tag-rename'(input) { if (await renameTag(input)) ctx.refresh({ force: true }); },
  async 'side-tag-hints'(input) {
    const t = (await listFolders()).find((x) => x.id === input.dataset.id);
    if (!t) return;
    const words = document.getElementById(`tag-words-${t.id}`)?.value ?? '';
    const about = document.getElementById(`tag-about-${t.id}`)?.value ?? '';
    const res = await setTagHints(t, { words, about });
    if (!res?.ok) { ctx.toast('It was changed elsewhere - try again.', { error: true }); return; }
    ctx.refresh({ force: true });
  },
  async 'side-tag-delete'(el) {
    const t = (await listFolders()).find((x) => x.id === el.dataset.id);
    if (!t) return;
    const res = await deleteFolder(t);
    if (!res?.ok) { ctx.toast('It was changed elsewhere - try again.', { error: true }); return; }
    if (chosenTag() === t.id) chooseTag(null);
    showUndo(`Deleted ${t.label}, restore it from Activity`, { noUndo: true });
    ctx.refresh({ force: true });
  },
  'side-tag'(el) {
    const tag = el.dataset.tag;
    chooseTag(chosenTag() === tag ? null : tag);
    const onList = /^#\/(library|actions)(\?|$)/.test(location.hash);
    if (onList) { cascadeNext(); ctx.refresh({ force: true }); } else ctx.go('#/library');
    drawSideTags();
  },
  'side-tag-clear'() { chooseTag(null); ctx.refresh({ force: true }); drawSideTags(); },
  async 'side-tag-undo'() {
    hideToast();
    const undo = lastDrop;
    lastDrop = null;
    clearTimeout(undoTimer);
    if (!undo) return;
    if (undo.taskTag) {
      const action = await getAction(undo.taskTag);
      if (action) await setActionTag(action, undo.tag, { reason: 'tag put back' });
      ctx.refresh({ force: true });
      drawSideTags().catch(() => {});
      return;
    }
    if (undo.task) {
      const action = await getAction(undo.task);
      if (action) {
        const res = await setActionDue(action, undo.due, { reason: 'day put back' });
        const after = await getAction(undo.task);
        if (res?.ok && undo.time && after) await setActionTime(after, undo.time);
      }
      ctx.refresh({ force: true });
      drawSideTags().catch(() => {});
      return;
    }
    const back = new Map();
    for (const [id, tag] of undo.before) back.set(tag, [...(back.get(tag) ?? []), id]);
    for (const [tag, ids] of back) await tagRecordings(ids, tag, { reason: 'tag put back' });
    ctx.refresh({ force: true });
  },
};
