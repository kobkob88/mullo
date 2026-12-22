import { h } from './dom.js';
import { actionRow } from './components.js';
import { rowState, groupByDue } from './panels/tasks.js';
import { listRecordings } from '../domain/recordings.js';
import { listedActions, getAction, setActionDue } from '../domain/actions.js';
import { account } from '../core/account.js';
import { localDate, addDays, parseLocalDate } from '../core/dates.js';
import { ctx } from './context.js';
import { newId } from '../core/ids.js';
import { expectedOf } from '../domain/waiting.js';

export function morningGroups(actions, today) {
  const g = groupByDue(actions, today);
  const at = (a) => a.due_time || '99:99';
  return { overdue: g.overdue, today: [...g.today].sort((a, b) => at(a).localeCompare(at(b))) };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export async function morningView({ now = new Date(), canAsk = false } = {}) {
  const today = localDate(now);
  const [recordings, actions] = await Promise.all([listRecordings(), listedActions()]);
  const titles = new Map(recordings.map((r) => [r.id, r.title]));
  const groups = morningGroups(actions, today);
  const owed = [...groups.overdue, ...groups.today].filter((a) => expectedOf(a));
  const overdue = groups.overdue.filter((a) => !expectedOf(a));
  const due = groups.today.filter((a) => !expectedOf(a));
  const name = account().on ? account().user()?.name ?? null : null;
  const row = (a, move) => {
    const li = actionRow(a, rowState(a, { recordingTitle: titles.get(a.recording_id), today }));
    li.append(h('button', {
      type: 'button', class: 'pill morning__move',
      'aria-label': `${move === 'today' ? 'Move to today' : 'Move to tomorrow'}: ${a.label}`,
      data: { action: 'morning-move', id: a.id, to: move },
    }, move === 'today' ? '→ Today' : 'Tomorrow'));
    return li;
  };
  const counts = [overdue.length ? plural(overdue.length, 'overdue', 'overdue') : null, plural(due.length, 'today', 'today')].filter(Boolean);
  return h('section', { class: 'card morning stack', 'aria-labelledby': 'morning-title' },
    h('header', { class: 'morning__head' },
      h('div', null,
        h('h2', { class: 'morning__title', id: 'morning-title', dir: 'auto' }, name ? `Good morning, ${name}` : 'Good morning'),
        h('span', { class: 'muted small' }, `${parseLocalDate(today).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })} · ${counts.join(' · ')}`)),
      h('a', { class: 'icon-btn', href: '#/ai', 'aria-label': 'Close Good morning' }, '×')),
    overdue.length || due.length || owed.length ? null : h('p', { class: 'morning__clear' }, '✓ All clear for this morning'),
    overdue.length ? h('h3', { class: 'day-head is-alert' }, `Overdue · ${overdue.length}`) : null,
    overdue.length ? h('ul', { class: 'action-list', data: { flip: 'morning-late', flipMode: 'size' } }, overdue.map((a) => row(a, 'today'))) : null,
    owed.length ? h('h3', { class: 'day-head' }, `Still waiting on · ${owed.length}`) : null,
    owed.length ? h('ul', { class: 'action-list', data: { flip: 'morning-owed', flipMode: 'size' } }, owed.map((a) => row(a, 'tomorrow'))) : null,
    due.length ? h('h3', { class: 'day-head' }, `Today · ${due.length}`) : null,
    due.length ? h('ul', { class: 'action-list', data: { flip: 'morning-today', flipMode: 'size' } }, due.map((a) => row(a, 'tomorrow'))) : null,
    h('div', { class: 'morning__foot' },
      overdue.length > 1 ? h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'morning-move-all' } }, 'Move all overdue to today') : h('span'),
      h('a', { class: 'small', href: '#/actions' }, 'All tasks ›')),
    canAsk && (overdue.length || due.length) ? h('p', { class: 'muted small' }, 'Or ask below: "move Call Dana to Friday", "what should I do first?"') : null);
}

export const actions = {
  async 'morning-move'(el) {
    const action = await getAction(el.dataset.id);
    if (!action) return;
    el.disabled = true;
    const today = localDate();
    const res = await setActionDue(action, el.dataset.to === 'today' ? today : addDays(today, 1));
    if (res.ok === false) ctx.toast(res.error ?? 'It changed meanwhile - try again.', { error: true });
    ctx.refresh({ force: true });
  },

  async 'morning-move-all'(el) {
    el.disabled = true;
    const today = localDate();
    const { overdue } = morningGroups(await listedActions(), today);
    const batch = newId();
    let failed = 0;
    for (const a of overdue) if ((await setActionDue(a, today, { batch })).ok === false) failed++;
    ctx.toast(failed ? `${failed} changed meanwhile - try again.` : `Moved ${overdue.length} to today`, { error: failed > 0 });
    ctx.refresh({ force: true });
  },
};
