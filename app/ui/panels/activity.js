import { h, userText } from '../dom.js';
import { pageHeader, emptyState } from '../components.js';
import { ctx } from '../context.js';
import { listActivity, restoreDeleted, revertEdit, pendingAudit } from '../../core/audit.js';
import { massDeleteAlerts } from '../../core/watchdog.js';
import { conflictCount } from '../../core/db.js';
import { timeOfDay } from '../../core/dates.js';
import { describe, isTechnical, whenLine, groupAutomatic, describeGroup } from '../activity-words.js';

export const screen = 'activity';

const LIMIT = 200;

const isCut = (e) => JSON.stringify(e.before?.cut ?? null) !== JSON.stringify(e.after?.cut ?? null);

const backToSettings = () => h('a', { class: 'back', href: '#/settings', data: { action: 'settings-back' } }, '‹ Settings');

export async function render() {
  const entries = await listActivity();
  const alerts = massDeleteAlerts(entries);
  const queued = pendingAudit().length;
  const conflicts = conflictCount();

  const health = h('section', { class: ['card', 'stack', alerts.length ? 'is-alert' : null] },
    h('h2', { class: 'card__title' }, 'Health'),
    alerts.length
      ? alerts.map((a) => h('p', { class: 'notice notice--alert' }, a.message, ' - check below and restore anything that should not have gone.'))
      : h('p', { class: 'small' }, 'No mass deletes.'),
    h('p', { class: 'small muted' }, `${queued} log entries waiting to be written · ${conflicts} refused writes this session (someone else got there first; nothing lost)`));

  if (!entries.length) return h('div', null, backToSettings(), pageHeader('History'), health, emptyState('Nothing yet'));

  const batchSize = new Map();
  for (const e of entries) if (e.batch) batchSize.set(e.batch, (batchSize.get(e.batch) ?? 0) + 1);
  const leadOf = new Map();
  for (const e of entries) {
    if (!e.batch) continue;
    const lead = leadOf.get(e.batch);
    const rank = (x) => (x.table === 'recordings' || (x.table === 'folders' && x.action === 'delete') ? 2 : x.action === 'update' ? 1 : 0);
    if (!lead || rank(e) > rank(lead)) leadOf.set(e.batch, e);
  }
  const shown = entries
    .filter(Boolean)
    .filter((e) => !e.batch || leadOf.get(e.batch) === e)
    .slice(0, LIMIT);
  const people = shown.filter((e) => !isTechnical(e));
  const system = shown.filter((e) => isTechnical(e));
  return h('div', null,
    backToSettings(), pageHeader('History'),
    alerts.length ? health : null,
    people.length ? h('ol', { class: 'activity card' }, groupAutomatic(people).map((x) => (x.group ? groupRow(x.group, batchSize) : activityRow(x.entry, batchSize)))) : emptyState('Nothing yet'),
    h('details', { class: 'activity__system card' },
      h('summary', { class: 'activity__system-title' }, `System changes (${system.length})`),
      h('p', { class: 'small muted' }, 'What Mullo did by itself to get notes ready. Kept for checking; nothing here needs you.'),
      alerts.length ? null : health,
      system.length ? h('ol', { class: 'activity' }, system.map((e) => activityRow(e, batchSize))) : null),
    entries.length > LIMIT ? h('p', { class: 'muted small' }, `Showing the latest ${LIMIT}.`) : null);
}

export function activityRow(e, batchSize = new Map(), { today } = {}) {
  const d = describe(e, { today });
  const more = e.batch && batchSize.get(e.batch) > 1 ? batchSize.get(e.batch) - 1 : 0;
  const undo = e.action === 'update' && e.before && (e.table !== 'transcripts' || isCut(e));
  return h('li', { class: 'activity__item' },
    h('span', { class: ['activity__icon', `is-${d.who}`] }, iconOf(d.icon)),
    h('div', { class: 'activity__body' },
      h('p', { class: 'activity__title' }, d.title),
      d.label ? userText('p', d.label, { class: 'activity__label' }) : null,
      d.from || d.to ? h('p', { class: 'activity__change small' },
        d.from ? userText('span', d.from, { class: d.to ? 'activity__from' : null }) : null,
        d.from && d.to ? h('span', { class: 'activity__arrow', 'aria-label': 'to' }, ' → ') : null,
        d.to ? userText('span', d.to) : null) : null,
      d.where ? h('p', { class: 'activity__change small' }, 'From ', userText('span', d.where)) : null,
      h('p', { class: 'activity__meta muted small' }, whenLine(e.at, { today, time: timeOfDay }),
        more ? ` · and ${more} more ${more === 1 ? 'change' : 'changes'} with it` : null)),
    e.action === 'delete' && e.before
      ? h('button', { type: 'button', class: 'btn btn--small', data: { action: 'activity-restore', id: e.id } }, 'Restore')
      : undo ? h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'activity-revert', id: e.id } }, 'Undo')
        : null);
}

const undoable = (e) => (e.action === 'update' && e.before && (e.table !== 'transcripts' || isCut(e))) || (e.action === 'delete' && e.before);
export function groupRow(group, batchSize = new Map(), { today } = {}) {
  const d = describeGroup(group, { today });
  const ids = group.filter(undoable).map((e) => e.id);
  return h('li', { class: 'activity__item activity__group' },
    h('span', { class: ['activity__icon', `is-${d.who}`] }, iconOf(d.icon)),
    h('div', { class: 'activity__body' },
      h('p', { class: 'activity__title' }, d.title),
      d.label ? userText('p', d.label, { class: 'activity__label' }) : null,
      h('p', { class: 'activity__meta muted small' }, whenLine(group[0].at, { today, time: timeOfDay }))),
    ids.length ? h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'activity-revert-group', ids: ids.join(',') } }, ids.length === group.length ? 'Undo all' : `Undo ${ids.length}`) : null,
    h('details', { class: 'activity__each' },
      h('summary', { class: 'small' }, 'See each'),
      h('ol', { class: 'activity' }, group.map((e) => activityRow(e, batchSize, { today })))));
}

const ICON = {
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  plus: ['M12 5v14', 'M5 12h14'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'],
  calendar: ['M4 6h16v14H4z', 'M4 10h16', 'M8 3v4', 'M16 3v4'],
  pencil: ['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4'],
  tag: ['M3 12V4h8l10 10-8 8z', 'M7.5 8h.01'],
  undo: ['M9 14L4 9l5-5', 'M4 9h10a6 6 0 010 12h-3'],
  learn: ['M9 18h6', 'M10 21h4', 'M12 3a6 6 0 00-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0012 3z'],
  link: ['M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1', 'M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1'],
  note: ['M6 3h9l4 4v14H6z', 'M9 12h7', 'M9 16h7'],
  scissors: ['M6 9a3 3 0 100-6 3 3 0 000 6z', 'M6 21a3 3 0 100-6 3 3 0 000 6z', 'M8.1 8.1L20 20', 'M8.1 15.9L20 4'],
  x: ['M6 6l12 12', 'M18 6L6 18'],
  spark: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z', 'M19 16v4', 'M17 18h4'],
  gear: ['M12 9a3 3 0 100 6 3 3 0 000-6z', 'M12 2v3', 'M12 19v3', 'M2 12h3', 'M19 12h3', 'M4.9 4.9L7 7', 'M17 17l2.1 2.1', 'M4.9 19.1L7 17', 'M17 7l2.1-2.1'],
};
function iconOf(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'activity__glyph');
  for (const d of ICON[name] ?? ICON.pencil) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

export const actions = {
  async 'activity-restore'(el) {
    el.disabled = true;
    try {
      const n = await restoreDeleted(el.dataset.id);
      ctx.toast(n > 1 ? `Restored ${n} records` : 'Restored');
    } catch (err) {
      ctx.toast(err.message, { error: true });
    }
    ctx.refresh({ force: true });
  },
  async 'activity-revert'(el) {
    el.disabled = true;
    try {
      await revertEdit(el.dataset.id);
      ctx.toast('Change undone');
    } catch (err) {
      ctx.toast(err.message, { error: true });
    }
    ctx.refresh({ force: true });
  },
  async 'activity-revert-group'(el) {
    el.disabled = true;
    const res = await undoEntries(String(el.dataset.ids ?? '').split(',').filter(Boolean));
    ctx.toast(res.kept ? `Undone ${res.done} of ${res.done + res.kept}; ${res.kept} changed since, so kept` : `Undone ${res.done} changes`, { error: res.done === 0 });
    ctx.refresh({ force: true });
  },
};

export async function undoEntries(ids, { revert = revertEdit, restore = restoreDeleted, list = listActivity } = {}) {
  const byId = new Map((await list()).map((e) => [e.id, e]));
  let done = 0;
  let kept = 0;
  const seen = new Set();
  for (const id of ids) {
    const e = byId.get(id);
    if (!e || (e.batch && seen.has(e.batch))) continue;
    if (e.batch) seen.add(e.batch);
    try {
      if (e.action === 'delete') await restore(id);
      else await revert(id);
      done += 1;
    } catch {
      kept += 1;
    }
  }
  return { done, kept };
}
