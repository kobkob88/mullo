import { h, userText } from './dom.js';
import { actionRow } from './components.js';
import { rowState, ownTagLabel, hintFor, tagMenuFor } from './panels/tasks.js';
import { listFolders, UNTAGGED } from '../domain/folders.js';
import { listRecordings } from '../domain/recordings.js';
import { listedActions } from '../domain/actions.js';
import { onTag, todayNumbers } from '../domain/today.js';
import { account } from '../core/account.js';
import { parseLocalDate } from '../core/dates.js';
import { desktopTagsOn, dayDropBar, tagScope } from './side-tags.js';

const plural = (n, one, many) => (n === 1 ? one : many);

export async function render({ now = new Date() } = {}) {
  const [recordings, actions, tags] = await Promise.all([listRecordings(), listedActions(), listFolders()]);
  const drag = desktopTagsOn();
  const scope = drag ? tagScope(tags) : { tag: null };
  const n = todayNumbers({ ...onTag({ recordings, actions, tag: scope.tag, liveIds: scope.live }), now });
  const name = account().on ? account().user()?.name ?? null : null;
  const titles = new Map(recordings.map((r) => [r.id, r.title]));
  const live = new Set(tags.map((t) => t.id));
  const tagOf = new Map(recordings.map((r) => [r.id, r.folder_id ?? null]));
  const ownTag = (a) => ownTagLabel(a, tagOf.get(a.recording_id), tags, live);
  const recOf = new Map(recordings.map((r) => [r.id, r]));
  const stat = (value, label) => h('div', { class: 'today__stat' }, h('b', null, value), h('span', null, label));
  return h('div', { class: 'today' },
    h('header', { class: 'page-head today__head' },
      h('h1', { class: 'page-head__title', dir: 'auto' }, name ? `${n.greeting}, ${name}` : n.greeting),
      h('span', { class: 'muted' }, parseLocalDate(n.today).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))),
    h('div', { class: 'today__stats' },
      stat(String(n.dueCount), 'to do today'),
      stat(String(n.recordingsToday), plural(n.recordingsToday, 'recording today', 'recordings today')),
      stat(`${n.minutesToday} min`, 'recorded today')),
    drag ? dayDropBar(n.today) : null,
    h('section', { class: 'day' },
      h('h2', { class: 'day-head today__list-head' }, h('span', null, 'To do', scope.tag ? [' · ', userText('bdi', scope.label)] : null),
        scope.tag
          ? h('button', { type: 'button', class: 'today__all', data: { action: 'side-tag-clear' } }, 'Show all')
          : h('a', { class: 'today__all', href: '#/actions' }, 'All ›')),
      n.tasks.length
        ? h('ul', { class: 'action-list card', data: { flip: 'today-list', flipMode: 'size' } },
          n.tasks.map((a) => actionRow(a, { ...rowState(a, { recordingTitle: titles.get(a.recording_id), today: n.today, drag }), ownTag: ownTag(a), hint: hintFor(a, recOf.get(a.recording_id), tags, live), tagMenu: tagMenuFor(a, tagOf.get(a.recording_id), tags, live) })))
        : scope.tag ? h('p', { class: 'muted' }, n.openCount ? 'Nothing due today ' : 'Nothing to do ',
          scope.tag === UNTAGGED ? 'without a tag.' : ['in ', userText('bdi', scope.label), '.'])
        : h('p', { class: 'muted' }, n.openCount ? 'Nothing due today.' : 'All clear. Tasks from your notes show up here.')));
}
