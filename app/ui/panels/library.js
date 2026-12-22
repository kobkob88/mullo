import { h, userText } from '../dom.js';
import { listRecordings, deleteRecordings, SOURCES } from '../../domain/recordings.js';
import { listedActions } from '../../domain/actions.js';
import { listFolders, tagCounts, movedInto, movedPillFor } from '../../domain/folders.js';
import { openTagSheet, tagSheet } from '../tag-sheet.js';
import { libraryFilter, setLibraryFilter, tagScope, useSelection, followedTag, desktopTagsOn, dropTagsPanel, UNTAGGED } from '../side-tags.js';
import { openLayer, closeLayer, layerGo } from '../back-layer.js';
import { mark, take, leaveThen } from '../motion.js';
import { joinRecordings, canJoin } from '../../domain/join.js';
import { canWrite } from '../../core/auth.js';
import { pageHeader, recordingCard, threadCard, dayHeading, emptyState, answerRows, aiNote } from '../components.js';
import { ctx } from '../context.js';
import { mascot } from '../mascot.js';
import { appMood } from '../mood.js';
import { formatDuration, relativeDay, timeOfDay, localDate } from '../../core/dates.js';
import { dueCounts, dueLine, onTag } from '../../domain/today.js';
import * as recording from './recording.js';
import { wrapupOn, wrapupNow, wrapupCard } from '../wrapup.js';
import { asksForNote, CLOSED_TASK } from '../../domain/watch-reply.js';
import { answerAskOn } from '../../domain/waiting.js';
import * as today from '../today.js';
import { LIST_W, listWidth } from '../split-drag.js';
import { canChat, askAboutTag } from '../../domain/chat.js';
import { sendMessage } from '../chat-view.js';
import { openAsk } from './search.js';
import { clearDraft } from '../drafts.js';
import { on } from '../../core/bus.js';
import { mulloAccount } from '../../core/account.js';
import { inPhoneApp, inAndroidApp } from '../../core/native.js';
import { platformOf } from '../../domain/report.js';
import { watchSetup, watchSetupState, watchWords, markWatchStep } from '../../domain/funnel.js';
import { knownPlan } from '../../core/ai-plan.js';
import { feedItems, stripLine } from '../../domain/mullo-ai-feed.js';
import { effectsAllowed, threadsOf, relatedIds } from '../../domain/effects.js';
import { closedDoneByNote } from '../../domain/effects-result.js';
import { requestsByNote, requestsFor, requestWords, askFollowUp, getRequest, claudeWorking, claudeWhere, OPEN } from '../../domain/agent.js';
import { followUpBox } from '../agent-cards.js';
import { getSettings } from '../../core/settings.js';
import { claimCardState, claimTrial, giftWords, claimedWords, ownKeyPays, waitWords, HELD_WORDS } from '../../domain/trial-offer.js';
import { closingBannerState, closingWords, putClosingAway } from '../../domain/closing.js';
import { unstoredList, retryUnstored, discardUnstored } from '../../domain/unstored.js';

export const screen = 'library';

let filterOpen = false;
let selecting = false;
const selected = new Set();
let busy = false;
let confirmingDelete = false;

export async function render({ open: openId = null, wide = false, thread: threadId = null } = {}) {
  const [recordings, actions, tags] = await Promise.all([listRecordings(), listedActions(), listFolders()]);
  const tagOf = new Map(tags.map((t) => [t.id, t.label]));
  const open = new Map();
  const done = new Map();
  for (const a of actions) {
    if (a.status === 'open' || a.status === 'in_progress') open.set(a.recording_id, (open.get(a.recording_id) ?? 0) + 1);
    else if (a.status === 'done') done.set(a.recording_id, (done.get(a.recording_id) ?? 0) + 1);
  }
  for (const [id, n] of closedDoneByNote(recordings, actions)) done.set(id, (done.get(id) ?? 0) + n);
  const threads = threadsOf(recordings);
  const related = relatedIds(recordings);
  const asks = await requestsByNote();
  const latest = (id) => asks.get(id)?.at(-1) ?? null;
  const askOf = (members) => members.map((m) => latest(m.id)).filter(Boolean).at(-1) ?? null;
  const members = threadId ? threads.get(threadId) ?? recordings.filter((r) => r.id === threadId) : null;
  const threadPage = threadId ? h('div', null, threadView(members, open, { inReader: wide, asks }), recording.threadSheet(members)) : null;
  if (threadPage && !wide) return threadPage;
  const shownId = threadId ?? openId;
  const scope = tagScope(tags);
  const count = (test) => recordings.filter(test).length;
  const perTag = tagCounts(recordings, scope.live, actions);
  const tagChoices = [...tags.map((t) => ({ value: `tag:${t.id}`, label: t.label, n: perTag.get(t.id) ?? 0 })),
    ...(tags.length && desktopTagsOn() ? [{ value: `tag:${UNTAGGED}`, label: 'Untagged', n: perTag.get(UNTAGGED) ?? 0 }] : [])]
    .filter((c) => c.n || c.value === `tag:${scope.tag}`);
  const present = Object.entries(SOURCES).filter(([k]) => recordings.some((r) => r.source === k));
  const sourceChoices = present.length > 1 ? present.map(([k, label]) => ({ value: `source:${k}`, label, n: count((r) => r.source === k) })) : [];
  if (![...tagChoices, ...sourceChoices].some((c) => c.value === libraryFilter())) setLibraryFilter('all');
  const filter = libraryFilter();
  const active = [...tagChoices, ...sourceChoices].find((c) => c.value === filter) ?? null;
  const [kind, key] = filter.split(':');
  const moved = kind === 'tag' ? movedInto(scope.tag, actions, recordings, scope.live) : new Map();
  const shown = recordings.filter((r) => kind === 'all' || (kind === 'tag' ? scope.has(r.folder_id) || moved.has(r.id) : r.source === key));
  const movedOf = (r) => (moved.has(r.id) && !scope.has(r.folder_id)
    ? { label: movedPillFor(scope.label, moved.get(r.id)), tasks: moved.get(r.id) } : null);
  for (const id of selected) if (!recordings.some((r) => r.id === id)) selected.delete(id);

  if (!recordings.length) {
    return h('div', null,
      pageHeader('Memory'),
      closingBanner(),
      watchCard(recordings),
      unstoredCard(),
      claimCard(),
      holdsLine(),
      h('div', { class: 'mullo-stage mullo-stage--empty' }, mascot('idle', { size: 'empty' })),
      emptyState('Nothing to mull yet',
        'Tap the red button below to record a meeting or a thought, or use your watch.'),
      askSheetView());
  }

  const keepThreads = desktopTagsOn() && kind !== 'source';
  const threaded = (kind === 'all' && !selecting) || keepThreads;
  const shownIds = new Set(shown.map((r) => r.id));
  const rows = threaded
    ? [...threads.values()].map((m) => m.filter((r) => shownIds.has(r.id))).filter((m) => m.length)
      .map((m) => ({ lead: m.at(-1), members: m })).sort((a, b) => (a.lead.recorded_at < b.lead.recorded_at ? 1 : -1))
    : shown.map((r) => ({ lead: r, members: [r] }));
  const groups = new Map();
  for (const row of rows) {
    const day = row.lead.local_date;
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(row);
  }
  const sum = (map, members) => members.reduce((n, r) => n + (map.get(r.id) ?? 0), 0);

  const maySelect = canWrite('recordings');
  const mayDrag = wide && maySelect && desktopTagsOn();
  if (!maySelect) selecting = false;
  const picked = recordings.filter((r) => selected.has(r.id));

  const hasChoices = tagChoices.length + sourceChoices.length > 0;
  if (!hasChoices || selecting) filterOpen = false;
  const list = h('div', null,
    pageHeader('Memory',
      h('div', { class: 'lib-tools' },
        hasChoices && !selecting ? filterMenu(tagChoices, sourceChoices, active) : null,
        maySelect && !selecting
          ? h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'library-select' } }, 'Select')
          : null)),
    h('p', { class: 'muted lib-count' }, countLine(recordings.length, active ? shown.length : null, rows.filter((row) => row.members.length > 1).length)),
    selecting ? null : closingBanner(),
    selecting ? null : moodCard(recordings, open),
    unstoredCard(),
    selecting ? null : watchCard(recordings),
    selecting ? null : claimCard(),
    selecting ? null : holdsLine(),
    selecting ? null : mulloAiStrip(recordings, { wrapup: wrapupOn() ? (await wrapupNow()).items : null }),
    selecting ? selectBar(picked) : null,
    !shown.length ? h('p', { class: 'muted' }, 'No notes here.') : null,
    [...groups].map(([day, recs]) => h('section', { class: 'day' },
      dayHeading(day),
      h('div', { class: 'stack' }, recs.map(({ members, lead: r }) => (members.length > 1
        ? threadCard(members, { openActions: sum(open, members), doneActions: sum(done, members), current: wide && members.some((m) => m.id === shownId), drag: mayDrag,
          tag: threadTag(members, tagOf), claude: askOf(members),
          select: selecting ? { checked: members.every((m) => selected.has(m.id)) } : null })
        : recordingCard(r, {
        openActions: open.get(r.id) ?? 0,
        doneActions: done.get(r.id) ?? 0,
        select: selecting ? { checked: selected.has(r.id) } : null,
        holdAction: maySelect && !selecting ? 'library-hold' : null,
        current: wide && r.id === openId,
        tag: tagOf.get(r.folder_id) ?? null,
        moved: movedOf(r),
        drag: mayDrag,
        claude: latest(r.id),
        related: related.has(r.id),
      })))))),
    await tagSheet(),
    askSheetView(),
    aiSheetView(recordings));
  if (!wide) return list;
  const dueText = dueLine(dueCounts(onTag({ recordings, actions, tag: followedTag(), liveIds: scope.live }).actions, localDate(new Date())));
  return h('div', { class: 'lib-split' },
    h('div', { class: 'lib-split__list', data: { keepScroll: 'library-list' } },
      h('a', { class: ['card', 'today-row', !shownId && 'is-current'], href: '#/library', 'aria-current': shownId ? null : 'page' },
        h('span', { class: 'today-row__top' },
          h('span', { class: 'today-row__title' }, 'Today'),
          dueText ? h('span', { class: 'today-row__counts' }, dueText) : null),
        h('span', { class: 'today-row__line' }, 'Your day and what’s to do')),
      list),
    !shownId && desktopTagsOn() ? dropTagsPanel(tags) : null,
    h('div', {
      class: 'lib-split__handle', id: 'lib-split-handle', role: 'separator', tabindex: '0',
      'aria-orientation': 'vertical', 'aria-label': 'Resize the list', title: 'Drag to resize. Double-click to reset.',
      'aria-valuemin': String(LIST_W.min), 'aria-valuemax': String(LIST_W.max), 'aria-valuenow': String(listWidth()),
    }),
    h('div', { class: 'lib-split__reader', data: { keepScroll: `reader:${threadId ? `thread:${threadId}` : openId ?? 'today'}` } },
      threadPage ?? (openId ? await recording.render({ id: openId, inReader: true }) : await today.render())));
}

export function countLine(all, shown, threads) {
  const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  return [shown === null ? n(all, 'recording') : `${shown} of ${n(all, 'recording')}`, threads ? n(threads, 'thread') : null].filter(Boolean).join(' · ');
}

export function threadTag(members, tagOf) {
  const labels = [...new Set(members.map((m) => tagOf.get(m.folder_id)).filter(Boolean))];
  return !labels.length ? null : labels.length === 1 ? labels[0] : `${labels[0]} +${labels.length - 1}`;
}

function threadAsks(rec) {
  if (!wrapupOn()) return null;
  const hidden = getSettings().wrapupHidden;
  const closedKey = (a) => {
    const task = a.id.slice(2);
    const p = (rec.effects?.proposals ?? []).find((x) => x.state === 'closed_auto' && (x.tasks ?? []).some((t) => t.id === task));
    return p ? `c:${rec.id}:${p.id}` : null;
  };
  const asks = asksForNote(rec).filter((a) => a.kind !== 'undo' || !hidden[closedKey(a)]);
  if (!asks.length) return null;
  return h('ul', { class: 'thread-asks' }, asks.map((a) => h('li', { class: ['thread-ask', a.kind === 'undo' && 'thread-ask--closed'] },
    a.kind === 'undo'
      ? h('span', { class: 'thread-ask__text' }, h('span', { class: 'thread-ask__what' }, CLOSED_TASK), userText('span', a.text.slice(CLOSED_TASK.length + 1), { class: 'thread-ask__name' }))
      : userText('span', a.text, { class: 'thread-ask__text' }),
    a.kind === 'undo'
      ? h('span', { class: 'thread-ask__go' },
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'thread-ask', id: rec.id, ask: a.id, answer: 'yes' } }, a.yes),
        closedKey(a) ? h('button', { type: 'button', class: 'icon-btn thread-ask__x', 'aria-label': 'Dismiss', title: 'Dismiss',
          data: { action: 'wrapup-hide-closed', key: closedKey(a) } }, '×') : null)
      : h('span', { class: 'thread-ask__go' },
        h('button', { type: 'button', class: 'btn btn--primary btn--small', data: { action: 'thread-ask', id: rec.id, ask: a.id, answer: 'yes' } }, a.yes),
        a.no ? h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'thread-ask', id: rec.id, ask: a.id, answer: 'no' } }, a.no) : null))));
}

export function threadView(members, open = new Map(), { inReader = false, asks = new Map() } = {}) {
  const back = inReader ? null : h('a', { class: 'back', href: '#/library' }, '‹ Memory');
  if (!members.length) return h('div', null, back, emptyState('This thread is gone'));
  const first = members[0];
  const last = members.at(-1);
  const total = members.reduce((n, r) => n + (Number(r.duration_ms) || 0), 0);
  const items = [];
  const today = localDate();
  const when = (day, ...rest) => h('span', { class: 'thread-when' },
    h('span', { class: ['thread-day', day === today && 'is-today'] }, relativeDay(day)),
    rest.filter(Boolean).map((x) => [h('span', { class: 'thread-when__dot', 'aria-hidden': 'true' }, ' · '), x]));
  members.forEach((r, i) => {
    items.push({ at: r.recorded_at, node: h('li', { class: 'thread-item' },
      when(r.local_date, timeOfDay(r.recorded_at), r.duration_ms ? formatDuration(r.duration_ms) : null),
      h('a', { class: 'thread-item__title', href: `#/rec/${r.id}` }, userText('bdi', r.title)),
      i ? h('span', { class: 'small thread-item__ai' }, '✦ Mullo AI linked it') : null,
      open.get(r.id) ? h('span', { class: 'chip chip--actions thread-item__todo' }, `${open.get(r.id)} to do`) : null,
      threadAsks(r)) });
    const onIt = claudeWorking((asks.get(r.id) ?? []).filter((q) => !q.result?.body).map((q) => q.id), () => ctx.refresh());
    (asks.get(r.id) ?? []).forEach((q, k) => {
      const asked = q.created_at ?? r.recorded_at;
      const words = requestWords(q.instruction);
      items.push({ at: k ? asked : `${r.recorded_at} `, node: h('li', { class: 'thread-item thread-item--ask' },
        when(k ? localDate(new Date(asked)) : r.local_date, k ? timeOfDay(asked) : null, k ? 'You followed up' : 'You asked Claude'),
        userText('p', words, { class: 'thread-item__text' }),
        q.result?.body ? null : h('span', { class: 'muted small', role: 'status' }, claudeWhere(onIt[q.id]) ?? 'Waiting for your Claude')) });
      if (q.result?.body) {
        const at = q.result.created_at ?? q.done_at ?? asked;
        items.push({ at, node: h('li', { class: 'thread-item thread-item--claude' },
          when(localDate(new Date(at)), timeOfDay(at), h('span', { class: 'thread-item__ai' }, '✦ Claude answered · Beta')),
          answerRows(q.result.body, { cls: 'thread-item__text thread-item__answer' }),
          h('a', { class: 'small', href: `#/rec/${r.id}` }, 'Open the note to save it as an update')) });
      }
    });
    for (const u of r.updates ?? []) {
      if (u.by === 'mullo-ai' || u.by === 'claude') continue;
      items.push({ at: u.at ?? r.recorded_at, node: h('li', { class: 'thread-item thread-item--update' },
        when(u.date, 'Update you added'),
        userText('p', u.text, { class: 'thread-item__text' })) });
    }
  });
  items.sort((a, b) => (a.at < b.at ? -1 : 1));
  const askedOn = [...members].reverse().find((m) => asks.get(m.id)?.length);
  const prior = askedOn ? asks.get(askedOn.id).at(-1) : null;
  const followUp = askedOn && canWrite('agent_requests') ? followUpBox(askedOn.id, prior) : null;
  return h('div', { class: 'thread-page' },
    back,
    pageHeader(userText('span', first.title)),
    h('p', { class: 'muted small' }, [members.length === 1 ? '1 note' : `${members.length} notes`, total ? formatDuration(total) : null, first.local_date === last.local_date ? relativeDay(first.local_date) : `${relativeDay(first.local_date)} to ${relativeDay(last.local_date)}`].filter(Boolean).join(' · ')),
    h('ol', { class: 'thread-timeline' }, items.map((x) => x.node)),
    followUp);
}

function watchCard(recordings) {
  const state = watchState(recordings);
  if (!state.show) return null;
  return h('section', { class: 'card watch-card', 'aria-labelledby': 'watch-card-title', data: { say: `Watch setup: ${state.doneCount} of 3 steps done` } },
    h('h2', { class: 'watch-card__title', id: 'watch-card-title' }, 'Capture a thought from your wrist'),
    watchSteps(state),
    h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'watch-none' } }, 'No watch'));
}

export function watchState(recordings) {
  const user = mulloAccount()?.user?.() ?? null;
  return watchSetupState({
    signedIn: Boolean(user),
    setup: watchSetup(user?.id),
    hasWatchNote: recordings.some((r) => r.source === 'watch'),
  });
}

export function watchSteps(state) {
  const words = watchWords(platformOf({ android: inAndroidApp(), phoneApp: inPhoneApp() }));
  const rows = [
    ['installed', 'Install Mullo on your watch', words.installed],
    ['shortcut', 'Put the record button on your watch face', words.shortcut],
    ['note', 'Record your first note from the watch', 'This step ticks by itself when the note arrives.'],
  ];
  return h('ol', { class: 'watch-steps' }, rows.map(([key, title, how], i) => {
    const done = state.steps[i].done;
    return h('li', { class: ['watch-step', done && 'is-done'] },
      h('span', { class: 'watch-step__title' }, `${i + 1}. ${title}`, done ? h('span', { class: 'watch-step__state' }, ' (Done)') : null),
      done ? null : h('span', { class: 'muted small' }, how),
      done || key === 'note' ? null
        : h('button', { type: 'button', class: 'btn btn--small', data: { action: 'watch-step', step: key } }, 'Done'));
  }));
}

let discarding = null;
export function unstoredCard(list = unstoredList()) {
  if (!list.length) return null;
  return h('section', { class: 'notice notice--alert stack', role: 'alert', 'aria-labelledby': 'unstored-title' },
    h('h2', { class: 'card__title', id: 'unstored-title' }, list.length === 1 ? 'A recording isn’t stored yet' : `${list.length} recordings aren’t stored yet`),
    h('p', null, list[0].message),
    list.map((u) => h('div', { class: 'row' },
      h('span', { class: 'muted small' }, `${u.title ?? 'Recording'}${u.durationMs ? ` · ${formatDuration(u.durationMs)}` : ''}`),
      h('button', { type: 'button', class: 'btn btn--small', data: { action: 'unstored-retry', key: u.key } }, 'Try again'),
      h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'unstored-discard', key: u.key } },
        discarding === u.key ? 'Discard for good' : 'Discard'))));
}

export function closingBanner() {
  const user = mulloAccount()?.user?.() ?? null;
  const state = closingBannerState({ plan: user ? knownPlan(user.id) : null });
  if (!state.show) return null;
  return h('section', { class: 'notice notice--alert stack', role: 'status', 'aria-labelledby': 'closing-title' },
    h('h2', { class: 'card__title', id: 'closing-title' }, 'Mullo is closing'),
    h('p', null, closingWords(state.date)),
    h('button', { type: 'button', class: 'btn btn--small', data: { action: 'closing-seen' } }, 'Got it'));
}

export function mulloAiStrip(recordings, { allowed = effectsAllowed(), wrapup = null } = {}) {
  const card = wrapup ? wrapupCard(wrapup) : null;
  if (card) return card;
  if (!allowed) return null;
  const items = feedItems(recordings, { dismissed: getSettings().mulloAiDismissed });
  const line = stripLine(items);
  if (!line) return null;
  const parts = [
    h('span', { class: 'ai-strip__name' }, 'Mullo AI'),
    userText('span', line, { class: 'ai-strip__line' }),
    h('span', { class: 'set-row__chev', 'aria-hidden': 'true' }, '›'),
  ];
  if (wrapup) return h('a', { class: 'card ai-strip', href: '#/ai/wrapup' }, parts);
  const repeatsToo = wrapupOn();
  const waiting = [...new Set(items.filter((i) => i.kind === 'waiting' || (repeatsToo && i.kind === 'repeat')).map((i) => i.recId))];
  if (!waiting.length) return h('a', { class: 'card ai-strip', href: '#/ai' }, parts);
  return h('button', { type: 'button', class: 'card ai-strip', 'aria-haspopup': 'dialog', data: { action: 'lib-ai-open', ids: waiting.join(' ') } }, parts);
}

let aiSheet = null;
function closeAiSheet() { aiSheet = null; }
function aiSheetView(recordings) {
  if (!aiSheet) return null;
  const byId = new Map(recordings.map((r) => [r.id, r]));
  const cards = aiSheet.map((id) => byId.get(id)).filter(Boolean).map((rec) => {
    const card = recording.effectsCard(rec, { canCheck: false });
    const repeats = wrapupOn() ? recording.repeatsCard(rec) : null;
    return card || repeats ? h('div', { class: 'stack' },
      h('a', { class: 'small', href: `#/rec/${encodeURIComponent(rec.id)}` }, userText('bdi', rec.title || 'Untitled note')),
      card, repeats) : null;
  }).filter(Boolean);
  const entering = take('ai-sheet');
  return [
    h('button', { type: 'button', class: ['chat-sheet-backdrop', entering && 'is-entering'], 'aria-label': 'Close', data: { action: 'lib-ai-close' } }),
    h('div', { class: ['chat-sheet', 'ask-sheet', entering && 'is-entering'], role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ai-sheet-title' },
      h('div', { class: 'chat-sheet__head' },
        h('h2', { class: 'card__title', id: 'ai-sheet-title' }, 'Mullo AI'),
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'lib-ai-close' } }, 'Close')),
      h('div', { class: 'chat-sheet__body stack' },
        cards.length ? cards : h('p', { class: 'muted small' }, 'Nothing waiting now.'),
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'lib-ai-all' } }, 'Everything Mullo AI did'))),
  ];
}

function holdsLine() {
  const n = knownPlan(mulloAccount()?.user?.()?.id)?.trialHolds;
  if (!(n > 0)) return null;
  return h('a', { class: 'notice', href: '#/settings/admin-trials' }, `Admin: ${n} free-minute ${n === 1 ? 'claim is' : 'claims are'} waiting for you`);
}

let claiming = false;
let claimProblem = null;
export function claimCard({ id = 'claim-card-title', line = null } = {}) {
  const user = mulloAccount()?.user?.() ?? null;
  const state = claimCardState({ signedIn: Boolean(user), plan: user ? knownPlan(user.id) : null, ownKey: ownKeyPays(ctx.config) });
  if (state.wait) {
    return h('section', { class: 'card stack', 'aria-labelledby': id },
      h('h2', { class: 'card__title', id }, state.wait === 'held' ? 'Free minutes' : 'No free minutes'),
      h('p', { class: 'muted small' }, waitWords(state.wait)));
  }
  if (!state.show) return null;
  return h('section', { class: 'card stack', 'aria-labelledby': id },
    h('h2', { class: 'card__title', id }, giftWords(state)),
    line ? h('p', { class: 'muted small' }, line) : null,
    h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'trial-claim' }, disabled: claiming }, claiming ? 'Claiming…' : 'Claim them'),
    claimProblem ? h('p', { class: 'notice notice--alert', role: 'alert' }, claimProblem) : null);
}

function moodCard(recordings, open) {
  const { mood, recording: rec, watchNote } = appMood(recordings);
  if (watchNote) {
    return h('div', { class: ['card', 'mood-card', 'mood-card--mulling'] },
      mascot('mulling', { size: 'card' }),
      h('span', { class: 'mood-card__text' },
        h('span', { class: 'mood-card__title' }, 'Mulling it over'),
        h('span', { class: 'mood-card__line' },
          ['From your watch', watchNote.duration_ms ? formatDuration(watchNote.duration_ms) : null].filter(Boolean).join(' · '))));
  }
  if (!rec || mood === 'idle' || mood === 'listening') return null;
  const n = open.get(rec.id) ?? 0;
  const [title, line] = {
    mulling: ['Mulling it over', [rec.title, rec.duration_ms ? formatDuration(rec.duration_ms) : null].filter(Boolean).join(' · ')],
    ready: [`Ready: ${rec.title}`, `${n ? `${n} action${n === 1 ? '' : 's'} · ` : ''}tap to open`],
    silent: ['No speech heard', 'Nothing was sent to the AI'],
    offline: ['Safe on this phone', 'It goes up by itself when the internet is back'],
  }[mood];
  return h('a', { class: ['card', 'mood-card', `mood-card--${mood}`], href: `#/rec/${rec.id}` },
    mascot(mood, { size: 'card' }),
    h('span', { class: 'mood-card__text' },
      h('span', { class: 'mood-card__title', dir: 'auto' }, title),
      h('span', { class: 'mood-card__line', dir: 'auto' }, line)));
}

function filterMenu(tagChoices, sourceChoices, active) {
  const filter = libraryFilter();
  const row = (value, label, n = null) => h('button', {
    type: 'button', class: ['filter-menu__row', filter === value && 'is-current'],
    'aria-pressed': String(filter === value), data: { action: 'library-filter-pick', filter: value },
  }, userText('span', label), n != null ? h('span', { class: 'filter-menu__n', 'aria-hidden': 'true' }, String(n)) : null,
  h('span', { class: 'filter-menu__tick', 'aria-hidden': 'true' }, filter === value ? '✓' : ''));
  const group = (label, list) => list.length
    ? h('div', { class: 'filter-menu__group', role: 'group', 'aria-label': label },
      h('p', { class: 'filter-menu__label', 'aria-hidden': 'true' }, label), list.map((c) => row(c.value, c.label, c.n)))
    : null;
  const entering = take('filter-menu');
  return h('div', { class: ['filter', !sourceChoices.length && 'filter--tags-only'] },
    h('button', {
      type: 'button', class: ['btn', 'btn--small', 'btn--ghost', 'filter__btn', active && 'is-on'],
      'aria-expanded': String(filterOpen), 'aria-label': active ? `Filter: ${active.label}` : null,
      data: { action: 'library-filter' },
    }, userText('span', active ? active.label : 'Filter'), h('span', { class: 'filter__caret', 'aria-hidden': 'true' }, '▾')),
    filterOpen ? [
      h('button', { type: 'button', class: ['filter-menu-backdrop', entering && 'is-entering'], tabindex: '-1', 'aria-hidden': 'true', data: { action: 'library-filter' } }),
      h('div', { class: ['card', 'filter-menu', entering && 'is-entering'] },
        row('all', 'All notes'),
        group('Tags', tagChoices),
        group('From', sourceChoices)),
    ] : null);
}
function closeFilter() { filterOpen = false; ctx.refresh({ force: true }); }

function endSelect() { selecting = false; confirmingDelete = false; selected.clear(); ctx.refresh({ force: true }); }
function startSelect(firstId = null) {
  selecting = true;
  confirmingDelete = false;
  selected.clear();
  if (firstId) selected.add(firstId);
  openLayer(endSelect);
  ctx.refresh({ force: true });
}
function stopSelect() { endSelect(); closeLayer(endSelect); }
useSelection({ ids: () => (selecting ? [...selected] : []), end: () => { if (selecting) stopSelect(); } });

function selectBar(picked) {
  const n = picked.length;
  const joinable = n >= 2 && picked.every(canJoin);
  if (confirmingDelete && n) {
    return h('div', { class: 'card select-bar select-bar--danger' },
      h('span', null, `Delete ${n} recording${n === 1 ? '' : 's'}, with their transcripts and tasks? You can restore them from Activity, all at once.`),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--danger', disabled: busy, data: { action: 'library-delete' } }, busy ? 'Deleting…' : `Delete ${n}`),
        h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'library-delete-cancel' } }, 'Keep them')));
  }
  return h('div', { class: 'card select-bar' },
    h('span', null, n ? `${n} selected` : 'Tick recordings'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--primary', disabled: !joinable || busy, title: 'Join needs two or more finished notes', data: { action: 'library-join' } }, busy ? 'Working…' : 'Join'),
      h('button', { type: 'button', class: 'btn', disabled: !n || busy, data: { action: 'library-tag-picked' } }, 'Tag'),
      h('button', { type: 'button', class: 'btn btn--ghost btn--danger', disabled: !n || busy, data: { action: 'library-delete-ask' } }, 'Delete'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'library-select-cancel' } }, 'Cancel')));
}

let askSheet = null;
on('note-typed', () => { askSheet = null; });
export function openAskSheet() { askSheet = canChat() ? 'ask' : 'write'; mark('ask-sheet'); openLayer(shutAsk); }
function shutAsk() { askSheet = null; ctx.refresh({ force: true }); }

function askSheetView() {
  if (!askSheet) return null;
  const tabs = [canChat() ? ['ask', 'Ask your notes'] : null, ['write', 'Write a note']].filter(Boolean);
  const entering = take('ask-sheet');
  return [
    h('button', { type: 'button', class: ['chat-sheet-backdrop', 'lib-ask-backdrop', entering && 'is-entering'], 'aria-label': 'Close', data: { action: 'lib-ask-close' } }),
    h('div', { class: ['chat-sheet', 'ask-sheet', 'lib-ask-sheet', entering && 'is-entering'], role: 'dialog', 'aria-modal': 'true', 'aria-label': askSheet === 'ask' ? 'Ask your notes' : 'Write a note' },
      h('div', { class: 'chat-sheet__head' },
        h('div', { class: 'filters ask-sheet__tabs', role: 'tablist', 'aria-label': 'Ask or write' },
          tabs.map(([value, label]) => h('button', {
            type: 'button', role: 'tab', class: ['pill', askSheet === value && 'is-active'], 'aria-selected': String(askSheet === value),
            data: { action: 'lib-ask-tab', tab: value },
          }, label))),
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'lib-ask-close' } }, 'Close')),
      h('div', { class: 'chat-sheet__body stack' },
        askSheet === 'ask'
          ? h('form', { class: 'stack', data: { action: 'lib-ask-send' } },
            h('p', { class: 'muted small' }, 'Ask about your recordings, or ask for an email, a message or a document. Only the recordings that match (or your latest ones) are sent to the AI.'),
            h('input', { name: 'question', dir: 'auto', autocomplete: 'off', enterkeyhint: 'send', placeholder: 'What did I promise the supplier?', 'aria-label': 'Question', data: { draft: 'lib-ask' } }),
            h('button', { type: 'submit', class: 'btn btn--primary' }, 'Ask'),
            aiNote())
          : h('form', { class: 'stack', data: { action: 'note-save' } },
            h('textarea', {
              id: 'note-text', rows: '6', dir: 'auto', 'aria-label': 'Note', data: { draft: 'note-text' },
              placeholder: 'Remind me to call Dana tomorrow about the invoice…',
            }),
            h('button', { type: 'submit', class: 'btn btn--primary' }, 'Save note')))),
  ];
}

const followingUp = new Set();
export const actions = {
  async 'unstored-retry'(el) {
    discarding = null;
    const res = await retryUnstored(el.dataset.key);
    if (!res.ok) { ctx.toast(res.message, { error: true }); return; }
    ctx.toast('Saved');
    ctx.refresh({ force: true });
  },
  'unstored-discard'(el) {
    if (discarding !== el.dataset.key) { discarding = el.dataset.key; ctx.refresh(); return; }
    discarding = null;
    discardUnstored(el.dataset.key);
    ctx.toast('Recording discarded');
    ctx.refresh({ force: true });
  },
  async 'thread-followup'(form) {
    const id = form.dataset.id;
    const text = form.elements.text.value.replace(/\s+/g, ' ').trim();
    if (!text || followingUp.has(id)) return;
    followingUp.add(id);
    let res;
    try {
      const last = (await requestsFor(id)).filter((r) => r.state !== 'cancelled').at(-1);
      if (last && OPEN.includes(last.state) && !last.result?.body) {
        ctx.toast('Claude is still on your last one. Send this after it answers.');
        ctx.refresh();
        return;
      }
      const prior = form.dataset.prior ? await getRequest(form.dataset.prior) : null;
      res = await askFollowUp(id, text, prior);
    } finally { followingUp.delete(id); }
    if (!res.ok) { ctx.toast(res.error ?? 'Could not send it - try again.', { error: true }); return; }
    form.elements.text.value = '';
    clearDraft(`followup-${form.dataset.id}`);
    ctx.toast('Sent to your Claude');
    ctx.refresh({ force: true });
  },
  'watch-step'(el) { markWatchStep(el.dataset.step); ctx.refresh({ force: true }); },
  'watch-none'() { markWatchStep('none'); ctx.refresh({ force: true }); },
  'closing-seen'() { putClosingAway(); ctx.refresh({ force: true }); },
  async 'trial-claim'() {
    if (claiming) return;
    claiming = true;
    claimProblem = null;
    ctx.refresh({ force: true });
    try {
      const report = await claimTrial(ctx.config.bridgeUrl);
      const p = knownPlan(mulloAccount().user()?.id);
      if (p?.plan === 'trial') ctx.toast(claimedWords(p));
      else if (report?.trialHeld) ctx.toast(HELD_WORDS);
    } catch (err) { claimProblem = err.message; } finally { claiming = false; ctx.refresh({ force: true }); }
  },
  'lib-ask-tab'(el) { askSheet = el.dataset.tab; ctx.refresh({ force: true }); },
  'lib-ask-close'() { leaveThen('.lib-ask-sheet, .lib-ask-backdrop', () => { askSheet = null; closeLayer(shutAsk); ctx.refresh({ force: true }); }); },
  async 'thread-ask'(el) {
    el.disabled = true;
    const rec = (await listRecordings()).find((r) => r.id === el.dataset.id);
    const res = rec ? await answerAskOn(rec, el.dataset.ask, el.dataset.answer) : { ok: false, error: 'That note is gone.' };
    if (res?.ok === false) ctx.toast(res.error ?? 'It changed meanwhile - try again.', { error: true });
    ctx.refresh({ force: true });
  },
  'lib-ai-open'(el) {
    aiSheet = String(el.dataset.ids ?? '').split(' ').filter(Boolean);
    mark('ai-sheet');
    openLayer(closeAiSheet);
    ctx.refresh({ force: true });
  },
  'lib-ai-close'() { closeAiSheet(); closeLayer(closeAiSheet); ctx.refresh({ force: true }); },
  'lib-ai-all'() { closeAiSheet(); layerGo('#/ai'); },
  async 'lib-ask-send'(form) {
    const text = form.elements.question.value.trim();
    if (!text) return;
    askSheet = null;
    clearDraft('lib-ask');
    askAboutTag(followedTag());
    openAsk();
    layerGo('#/ai');
    await sendMessage(text);
  },

  'library-filter'() {
    if (filterOpen) { leaveThen('.filter-menu, .filter-menu-backdrop', () => { closeFilter(); closeLayer(closeFilter); }); return; }
    filterOpen = true;
    mark('filter-menu');
    openLayer(closeFilter);
    ctx.refresh({ force: true });
  },
  'library-filter-pick'(el) {
    setLibraryFilter(el.dataset.filter);
    leaveThen('.filter-menu, .filter-menu-backdrop', () => { closeFilter(); closeLayer(closeFilter); });
  },

  'library-tag-picked'() {
    openTagSheet([...selected], { then: stopSelect });
  },

  'library-select'() { startSelect(); },
  'library-select-cancel'() { stopSelect(); },

  'library-hold'(el) {
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(15);
    startSelect(el.dataset.id);
  },

  'library-delete-ask'() { if (selected.size) { confirmingDelete = true; ctx.refresh({ force: true }); } },
  'library-delete-cancel'() { confirmingDelete = false; ctx.refresh({ force: true }); },

  async 'library-delete'() {
    if (!selected.size || busy) return;
    busy = true;
    ctx.refresh({ force: true });
    try {
      const res = await deleteRecordings([...selected], { reason: 'deleted together from the Library' });
      stopSelect();
      ctx.toast(res.failed
        ? `Deleted ${res.deleted}; ${res.failed} changed meanwhile and were kept`
        : `Deleted ${res.deleted} - restore them from Activity, all at once`, { error: Boolean(res.failed) });
    } finally {
      busy = false;
      ctx.refresh({ force: true });
    }
  },

  'library-pick'(el) {
    for (const id of (el.dataset.ids ?? el.dataset.id).split(' ').filter(Boolean)) {
      if (el.checked) selected.add(id); else selected.delete(id);
    }
    ctx.refresh({ force: true });
  },

  async 'library-join'() {
    if (selected.size < 2 || busy) return;
    busy = true;
    ctx.refresh({ force: true });
    try {
      const res = await joinRecordings([...selected]);
      if (!res.ok) { ctx.toast(res.error, { error: true }); return; }
      selecting = false;
      selected.clear();
      ctx.toast(res.aiError
        ? `Joined ${res.count} notes - the summary is the rough offline one (${res.aiError})`
        : `Joined ${res.count} notes into one - the originals can be restored from Activity`, { error: Boolean(res.aiError) });
      ctx.go(`#/rec/${res.id}`);
    } finally {
      busy = false;
      ctx.refresh({ force: true });
    }
  },
};
