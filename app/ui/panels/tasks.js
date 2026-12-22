import { h, userText } from '../dom.js';
import { pageHeader, actionRow, emptyState } from '../components.js';
import { ctx } from '../context.js';
import { listedActions, getAction, setActionStatus, setActionType, setActionDue, setActionTime, renameAction, setActionRepeat } from '../../domain/actions.js';
import { addToCalendar, remindersOnPhone, exactRemindersAllowed, askExactReminders, inPhoneApp } from '../../core/native.js';
import { openCalendarMenu, downloadIcs } from '../calendar-menu.js';
import { canWrite } from '../../core/auth.js';
import { listRecordings } from '../../domain/recordings.js';
import { localDate, localTime, formatTime, relativeDay } from '../../core/dates.js';
import { getSettings } from '../../core/settings.js';
import { disk } from '../../core/disk.js';
import { eventOf } from '../../domain/one-tap.js';
import { sendDraft } from '../task-draft.js';
import { mark, take } from '../motion.js';
import { listFolders, taskTagOf, taskMovedOff, suggestTag, tagHintsOn, taskTagCounts, UNTAGGED } from '../../domain/folders.js';
import { tagScope, desktopTagsOn, dayDropBar, dropTaskOnTag, chooseTag, chosenTag } from '../side-tags.js';
import { dismissTagHint } from '../../domain/actions.js';
import { cascadeNext, slideBack, tickAway } from '../flourish.js';
import { hideToast } from '../toast.js';

export const screen = 'actions';

let filter = 'open';
export const taskStatus = () => filter;
let when = null;
let openTask = null;
let editTask = null;
let editText = null;

function focusSoon(id, { select = false } = {}) {
  const tryNow = (tries) => {
    const el = document.getElementById(id);
    if (el) { el.focus(); if (select) el.select?.(); return; }
    if (tries) setTimeout(() => tryNow(tries - 1), 25);
  };
  if (typeof document !== 'undefined') tryNow(20);
}

export function ownTagLabel(action, noteTag, tags, liveIds) {
  if (!taskMovedOff(action, noteTag, liveIds)) return null;
  const tag = taskTagOf(action, noteTag, liveIds);
  return tag ? tags.find((t) => t.id === tag)?.label ?? null : 'Untagged';
}

export function hintFor(action, rec, tags, liveIds) {
  if (!desktopTagsOn() || !tagHintsOn()) return null;
  const pick = suggestTag(action, rec, tags, liveIds);
  return pick ? pick.map((id) => ({ id, label: tags.find((t) => t.id === id)?.label ?? '' })).filter((t) => t.label) : null;
}

export function tagMenuFor(action, noteTag, tags, liveIds) {
  if (!desktopTagsOn() || !tags.length) return null;
  return {
    options: [...tags.map((t) => ({ id: t.id, label: t.id === noteTag ? `${t.label} · its note` : t.label })), { id: UNTAGGED, label: liveIds.has(noteTag) ? 'Untagged' : 'Untagged · its note' }],
    current: taskTagOf(action, noteTag, liveIds) ?? UNTAGGED,
  };
}

function tagChips(actions, recordings, tags, scope) {
  if (!desktopTagsOn() || !tags.length) return null;
  const count = taskTagCounts(actions, recordings, scope.live, filter);
  const chip = (id, label) => h('button', {
    type: 'button', class: ['pill', 'pill--date', 'tag-chip', (scope.tag ?? null) === id && 'is-on'], 'aria-pressed': String((scope.tag ?? null) === id),
    data: { action: 'tasks-tag', tag: id ?? '' },
  }, userText('span', label), id && count.get(id) ? h('span', { class: 'pill__n', data: { count: `tag-${id}` } }, String(count.get(id))) : null);
  return h('div', { class: 'filters tag-filters', role: 'group', 'aria-label': 'Tag' },
    chip(null, 'All tags'), tags.map((t) => chip(t.id, t.label)), chip(UNTAGGED, 'Untagged'));
}

export function rowState(a, extra = {}) {
  return {
    ...extra,
    open: openTask === a.id || editTask === a.id || Boolean(extra.focused),
    editing: editTask === a.id ? (editText ?? a.label) : null,
    opening: take(`task-open:${a.id}`),
    flash: ['type', 'due', 'time'].find((what) => take(`task-flash:${a.id}:${what}`)) ?? null,
  };
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const highFirst = (list) => [...list.filter((a) => a.priority === 'high'), ...list.filter((a) => a.priority !== 'high')];

export function groupByDue(items, today, recordedAt = new Map()) {
  const groups = { overdue: [], today: [], upcoming: [], someday: [], done: [] };
  for (const a of items) {
    if (a.status === 'done' || a.status === 'cancelled') groups.done.push(a);
    else if (!a.due_date) groups.someday.push(a);
    else if (a.due_date < today) groups.overdue.push(a);
    else if (a.due_date === today) groups.today.push(a);
    else groups.upcoming.push(a);
  }
  groups.upcoming.sort((a, b) => a.due_date.localeCompare(b.due_date));
  groups.overdue.sort((a, b) => a.due_date.localeCompare(b.due_date));
  const when = (a) => recordedAt.get(a.recording_id) ?? a.created_at ?? '';
  groups.someday.sort((a, b) => when(b).localeCompare(when(a))
    || (a.created_at ?? '').localeCompare(b.created_at ?? ''));
  for (const g of ['overdue', 'today', 'upcoming', 'someday']) groups[g] = highFirst(groups[g]);
  return groups;
}

const GROUP_LABEL = { overdue: 'Overdue', today: 'Today', upcoming: 'Coming up', someday: 'No date', done: 'Done' };
const DATE_GROUPS = ['overdue', 'today', 'upcoming', 'someday'];

export function dateChips(groups, chosen = null) {
  return DATE_GROUPS.map((key) => ({ key, label: GROUP_LABEL[key], n: groups[key].length, active: key === chosen }))
    .filter((c) => c.n || c.active);
}

export function shownGroups(status, chosen = null) {
  if (status === 'done') return ['done'];
  const order = status === 'open' ? DATE_GROUPS : [...DATE_GROUPS, 'done'];
  return chosen ? order.filter((g) => g === chosen) : order;
}

const EXACT_ASKED = 'echo:reminders:exact-asked';
const LATE_SEEN = 'echo:reminders:late-ok';

function lateNote(items) {
  if (!remindersOnPhone() || exactRemindersAllowed() !== false || disk.get(LATE_SEEN, false) || !getSettings().reminders) return null;
  if (!items.some((a) => a.due_date && a.due_time && (a.status === 'open' || a.status === 'in_progress'))) return null;
  return h('div', { class: 'notice reminder-note' },
    h('span', null, 'Reminders may ring up to 10 minutes late: Mullo isn\'t allowed to set exact alarms.'),
    h('span', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'reminders-exact' } }, 'Ring on time'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'reminders-late-ok' } }, 'OK')));
}

export async function render({ focus = null } = {}) {
  const today = localDate();
  const [everyTask, recordings, tags] = await Promise.all([listedActions(), listRecordings(), listFolders()]);
  const titles = new Map(recordings.map((r) => [r.id, r.title]));
  const scope = desktopTagsOn() ? tagScope(tags) : { tag: null };
  const tagOf = new Map(recordings.map((r) => [r.id, r.folder_id ?? null]));
  const all = scope.tag ? everyTask.filter((a) => scope.has(taskTagOf(a, tagOf.get(a.recording_id), scope.live))) : everyTask;
  const live = new Set(tags.map((t) => t.id));
  const recOf = new Map(recordings.map((r) => [r.id, r]));
  const rowOf = (a, extra) => rowState(a, { ...extra, ownTag: ownTagLabel(a, tagOf.get(a.recording_id), tags, live), hint: hintFor(a, recOf.get(a.recording_id), tags, live), tagMenu: tagMenuFor(a, tagOf.get(a.recording_id), tags, live) });
  const focused = focus ? all.find((a) => a.id === focus) ?? null : null;
  const items = focused ? all.filter((a) => a !== focused) : all;
  const groups = groupByDue(items, today, new Map(recordings.map((r) => [r.id, r.recorded_at])));
  const dated = filter === 'done' ? null : when;
  const order = shownGroups(filter, dated);

  const switcher = h('div', { class: 'filters', role: 'group', 'aria-label': 'Show' },
    [['open', 'To do'], ['done', 'Done'], ['all', 'All']].map(([value, label]) =>
      h('button', {
        type: 'button', class: ['pill', filter === value && 'is-active'], 'aria-pressed': String(filter === value),
        data: { action: 'tasks-filter', filter: value },
      },
      filter === value ? h('span', { class: 'pill__thumb', 'aria-hidden': 'true', data: { flip: 'tasks-filter', flipMode: 'slide' } }) : null,
      label)),
    filter === 'done' ? null : h('span', { class: 'filters__line', 'aria-hidden': 'true' }),
    filter === 'done' ? null : dateChips(groups, dated).map((c) =>
      h('button', {
        type: 'button', class: ['pill', 'pill--date', c.key === 'overdue' && 'pill--late', c.active && 'is-on'], 'aria-pressed': String(c.active),
        data: { action: 'tasks-when', when: c.key },
      }, c.label, h('span', { class: 'pill__n', data: { count: `when-${c.key}` } }, String(c.n)))));

  const sections = order.filter((g) => groups[g].length).map((g) =>
    h('section', { class: 'day' },
      h('h2', { class: ['day-head', g === 'overdue' && 'is-alert'], data: { flip: `head-${g}` } }, `${GROUP_LABEL[g]} · `, h('span', { data: { count: `head-${g}` } }, String(groups[g].length))),
      h('ul', { class: 'action-list card', data: { flip: `list-${g}`, flipMode: 'size' } },
        groups[g].map((a) => actionRow(a, rowOf(a, { recordingTitle: titles.get(a.recording_id), today, drag: desktopTagsOn() }))))));

  return h('div', null,
    pageHeader('To do'),
    focused
      ? h('section', { class: 'day' },
        h('h2', { class: 'day-head' }, 'Reminder'),
        h('ul', { class: 'action-list card', data: { flip: 'list-focus', flipMode: 'size' } }, actionRow(focused, rowOf(focused, { recordingTitle: titles.get(focused.recording_id), today, focused: true }))))
      : null,
    lateNote(all),
    scope.tag ? h('p', { class: 'tag-scope muted small' },
      'Only ', userText('bdi', scope.label), ' · ',
      h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'side-tag-clear' } }, 'Show all')) : null,
    switcher,
    tagChips(everyTask, recordings, tags, scope),
    desktopTagsOn() && filter !== 'done' ? dayDropBar(today) : null,
    sections.length ? sections : dated
      ? emptyState(`Nothing ${dated === 'someday' ? 'without a date' : GROUP_LABEL[dated].toLowerCase()}`, 'Press the chip again to see everything.')
      : emptyState(filter === 'done' ? 'Nothing done yet' : 'All clear', 'Action items from your recordings show up here.'));
}

export const actions = {
  'tasks-filter'(el) {
    if (filter !== el.dataset.filter) cascadeNext();
    filter = el.dataset.filter;
    ctx.refresh({ force: true });
  },
  'tasks-tag'(el) {
    const tag = el.dataset.tag || null;
    chooseTag(chosenTag() === tag ? null : tag);
    cascadeNext();
    ctx.refresh({ force: true });
  },
  'tasks-when'(el) {
    when = when === el.dataset.when ? null : el.dataset.when;
    cascadeNext();
    ctx.refresh({ force: true });
  },
  async 'action-undo-done'(el) {
    const action = await getAction(el.dataset.id);
    hideToast();
    if (!action) return;
    const res = await setActionStatus(action, 'open');
    if (!res.ok) { ctx.toast('That changed meanwhile - refreshed.', { error: true }); ctx.refresh({ force: true }); return; }
    slideBack(action.id);
    ctx.refresh({ force: true });
  },

  'action-open'(el) {
    const id = el.dataset.id;
    openTask = openTask === id ? null : id;
    if (editTask && editTask !== openTask) editTask = null;
    if (openTask) mark(`task-open:${id}`);
    ctx.refresh({ force: true });
  },

  'action-edit'(el) {
    editTask = el.dataset.id;
    editText = null;
    openTask = el.dataset.id;
    ctx.refresh({ force: true });
    focusSoon(`task-edit-${el.dataset.id}`, { select: true });
  },
  'action-edit-type'(el) { editText = el.value; },
  'action-edit-cancel'(el) {
    editTask = null;
    editText = null;
    ctx.refresh({ force: true });
    focusSoon(`task-edit-btn-${el.dataset.id}`);
  },
  async 'action-rename'(form) {
    const id = form.dataset.id;
    const value = form.elements.label.value;
    const res = await renameAction({ id, updated_at: form.dataset.stamp }, value);
    if (res.ok === false) {
      editText = value;
      ctx.toast(res.error ?? 'This task changed meanwhile. Your words are kept: check them and Save again.', { error: true });
      ctx.refresh({ force: true });
      return;
    }
    editTask = null;
    editText = null;
    ctx.refresh({ force: true });
    focusSoon(`task-edit-btn-${id}`);
  },

  async 'action-type'(el) {
    const action = await getAction(el.dataset.id);
    if (!action) return;
    const res = await setActionType(action, el.value);
    if (res.ok === false) ctx.toast(res.error ?? 'It changed meanwhile - try again.', { error: true });
    else mark(`task-flash:${action.id}:type`);
    ctx.refresh({ force: true });
  },

  'action-due-pick'(el) {
    const input = el.nextElementSibling;
    try { input.showPicker(); } catch { input.focus(); input.click(); }
  },

  async 'action-due'(el) {
    const action = await getAction(el.dataset.id);
    if (!action) return;
    const due = el.value || null;
    const res = await setActionDue(action, due);
    if (res.ok === false) ctx.toast(res.error ?? 'It changed meanwhile - try again.', { error: true });
    else mark(`task-flash:${action.id}:due`);
    ctx.refresh({ force: true });
  },

  async 'action-time'(el) {
    const action = await getAction(el.dataset.id);
    if (!action) return;
    const time = el.value || null;
    const res = await setActionTime(action, time);
    if (res.ok !== false) mark(`task-flash:${action.id}:time`);
    ctx.refresh({ force: true });
    if (res.ok === false) { ctx.toast(res.error ?? 'It changed meanwhile - try again.', { error: true }); return; }
    if (!time) return;
    if (`${action.due_date}T${time}` < `${localDate()}T${localTime()}`) ctx.toast(`At ${formatTime(time)}. That time has passed, so it won't ring.`);
    else if (!remindersOnPhone()) ctx.toast(`At ${formatTime(time)}. Reminders ring in the Android app.`);
    else if (!getSettings().reminders) ctx.toast(`At ${formatTime(time)}. Task reminders are off in Settings.`);
    else if (exactRemindersAllowed() === false && !disk.get(EXACT_ASKED, false)) {
      disk.set(EXACT_ASKED, true);
      ctx.toast('Allow "Alarms & reminders" so Mullo rings on time');
      askExactReminders();
    }
  },

  'reminders-exact'() { askExactReminders(); },
  'reminders-late-ok'() {
    disk.set(LATE_SEEN, true);
    ctx.refresh({ force: true });
  },

  async 'action-do'(el) {
    const action = await getAction(el.dataset.id);
    if (!action) return;
    if (action.type === 'draft_email' || action.type === 'send_message') {
      await sendDraft(action);
      ctx.refresh({ force: true });
    } else if (addToCalendar({ title: action.label, description: action.context ?? '', ...eventOf(action) })) {
      if (!action.due_date) ctx.toast('No date was said - the event is set for tomorrow');
    } else if (!inPhoneApp()) {
      openCalendarMenu(action);
    } else {
      downloadIcs(action);
      ctx.toast(action.due_date ? 'Calendar event created - open it to add it' : 'No date was said - the event is set for tomorrow');
    }
  },

  async 'tag-hint-take'(el) { await dropTaskOnTag(el.dataset.id, el.dataset.tag); },
  async 'action-tag'(el) { await dropTaskOnTag(el.dataset.id, el.value); },
  async 'tag-hint-off'(el) {
    const action = await getAction(el.dataset.id);
    if (!action) return;
    const res = await dismissTagHint(action);
    if (res?.ok === false) ctx.toast('That changed meanwhile - try again.', { error: true });
    ctx.refresh({ force: true });
  },

  async 'action-toggle'(el) {
    const action = await getAction(el.dataset.id);
    if (!action) return;
    const row = el.closest('.action-row');
    const away = el.checked && row && filter === 'open' && row.closest('.view')?.querySelector('[data-action="tasks-filter"]');
    if (away && !reducedMotion()) await tickAway(row);
    else if (el.checked && row && !reducedMotion()) {
      row.classList.add('is-leaving');
      await sleep(380);
    }
    if (openTask === action.id && el.checked) openTask = null;
    const res = await setActionStatus(action, el.checked ? 'done' : 'open');
    if (!res.ok) ctx.toast('That changed meanwhile - refreshed.', { error: true });
    else if (res.next) ctx.toast(`Done for now - next on ${relativeDay(res.next)}`);
    else if (away) ctx.toast('Done', { action: { label: 'Undo', name: 'action-undo-done', data: { id: action.id, magnet: '' } } });
    ctx.refresh({ force: true });
  },

  async 'action-repeat-stop'(el) {
    const action = await getAction(el.dataset.id);
    if (!action) return;
    const res = await setActionRepeat(action, null);
    if (!res.ok) ctx.toast(res.error ?? 'That changed meanwhile - refreshed.', { error: true });
    else ctx.toast('No longer repeats');
    ctx.refresh({ force: true });
  },
};
