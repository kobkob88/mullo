import { h } from './dom.js';
import { ctx } from './context.js';
import { openLayer, closeLayer } from './back-layer.js';
import { mark, take, leaveThen } from './motion.js';
import { buildIcs, icsFilename, googleCalendarUrl, outlookCalendarUrl } from '../domain/one-tap.js';

let open = null;

export const calendarMenuOpen = (id) => open?.id === id;

const noteLink = (action) => (action.recording_id && globalThis.location
  ? `${location.origin}${location.pathname}#/rec/${action.recording_id}` : null);

export function downloadIcs(action) {
  const url = URL.createObjectURL(new Blob([buildIcs(action)], { type: 'text/calendar' }));
  const link = h('a', { href: url, download: icsFilename(action) });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function close() { open = null; ctx.refresh({ force: true }); }
const leave = (then) => leaveThen('.cal-menu, .cal-menu-backdrop', () => { close(); closeLayer(close); then?.(); });

export function openCalendarMenu(action) {
  if (open) { leave(); return; }
  open = action;
  mark('cal-menu');
  openLayer(close);
  ctx.refresh({ force: true });
}

export function calendarMenu(action) {
  if (!calendarMenuOpen(action.id)) return null;
  const entering = take('cal-menu');
  const row = (name, label, icon) => h('button', {
    type: 'button', class: 'filter-menu__row', role: 'menuitem', data: { action: name },
  }, h('span', { class: 'cal-menu__icon', 'aria-hidden': 'true' }, icon), h('span', null, label));
  return [
    h('button', { type: 'button', class: ['filter-menu-backdrop', 'cal-menu-backdrop', entering && 'is-entering'], tabindex: '-1', 'aria-hidden': 'true', data: { action: 'calendar-menu-close' } }),
    h('div', { class: ['card', 'filter-menu', 'cal-menu', entering && 'is-entering'], role: 'menu', 'aria-label': 'Add to calendar' },
      row('calendar-google', 'Google Calendar', 'G'),
      row('calendar-outlook', 'Outlook', 'O'),
      row('calendar-ics', 'Download .ics (Apple / other)', '⤓')),
  ];
}

const openTab = (url) => { globalThis.open?.(url, '_blank', 'noopener'); };

export const actions = {
  'calendar-menu-close'() { if (open) leave(); },
  'calendar-google'() {
    const action = open;
    if (!action) return;
    openTab(googleCalendarUrl(action, { link: noteLink(action) }));
    leave();
  },
  'calendar-outlook'() {
    const action = open;
    if (!action) return;
    openTab(outlookCalendarUrl(action, { link: noteLink(action) }));
    leave();
  },
  'calendar-ics'() {
    const action = open;
    if (!action) return;
    downloadIcs(action);
    leave(() => ctx.toast(action.due_date ? 'Calendar file downloaded' : 'Calendar file downloaded, set for tomorrow (no date was said)'));
  },
};
