import { h, userText } from './dom.js';
import { ctx } from './context.js';
import { listRecordings } from '../domain/recordings.js';
import { listedActions, getAction, setActionStatus } from '../domain/actions.js';
import { allRequests } from '../domain/agent.js';
import { applyProposal, answerRepeat, undoProposal } from '../domain/effects.js';
import { markDraftShared } from '../domain/task-drafts.js';
import { draftOf } from '../domain/one-tap.js';
import { draftAsText } from '../domain/chat.js';
import { wrapupItems, doneToday, doneLine, countsLine, hide, fromNote, closedToday } from '../domain/wrapup.js';
import { getSettings, updateSettings } from '../core/settings.js';
import { localDate, addDays } from '../core/dates.js';
import { shareText, copyText } from '../core/native.js';
import { knownPlan } from '../core/ai-plan.js';
import { mulloAccount } from '../core/account.js';

export const HASH = '#/ai/wrapup';

export function wrapupOn() {
  try { return Boolean(knownPlan(mulloAccount()?.user?.()?.id)?.admin); } catch { return false; }
}

export async function wrapupNow(now = Date.now()) {
  const [recordings, actions, requests] = await Promise.all([listRecordings(), listedActions(), allRequests()]);
  const items = wrapupItems({ recordings, actions, requests, hidden: getSettings().wrapupHidden, now });
  const hidden = getSettings().wrapupHidden;
  const closed = closedToday(recordings, now).filter((c) => !hidden[closedKey(c)]);
  return { items, recordings, actions, closed };
}
const closedKey = (c) => `c:${c.recId}:${c.proposalId}`;
function dismissFeed(keys) {
  const before = getSettings().mulloAiDismissed;
  updateSettings({ mulloAiDismissed: [...before.filter((k) => !keys.includes(k)), ...keys].slice(-200) });
}

function closedView(closed) {
  if (!closed.length) return null;
  return h('section', { class: 'stack wrap-closed', 'aria-labelledby': 'wrap-closed-title' },
    h('h2', { class: 'wrap-closed__title', id: 'wrap-closed-title' }, closed.length === 1 && closed[0].labels.length === 1 ? 'Mullo closed this task today' : 'Mullo closed these tasks today'),
    h('ul', { class: 'wrap-list' }, closed.map((c) => h('li', { class: 'wrap-row', dir: 'ltr', data: { swipe: closedKey(c), swipeOnly: 'left' } },
      h('div', { class: 'wrap-row__under wrap-row__under--left', 'aria-hidden': 'true' }, 'Dismiss', h('span', { class: 'wrap-row__icon' }, '×')),
      h('div', { class: 'wrap-row__front', data: { swipeFront: '' } },
        h('div', { class: 'wrap-row__text' },
          userText('span', `✓ ${c.labels.join(', ')}`, { class: 'wrap-row__title' }),
          userText('span', c.title ? `From ${c.title}` : 'Closed by itself', { class: 'wrap-row__why' })),
        h('button', { type: 'button', class: 'wrap-row__go', 'aria-label': `Undo: Mullo closed ${c.labels.join(', ')}`,
          data: { action: 'wrapup-undo-close', rec: c.recId, proposal: c.proposalId } }, 'Undo'),
        h('button', { type: 'button', class: 'icon-btn wrap-row__dots', 'aria-label': `Dismiss: ${c.labels.join(', ')}`,
          data: { action: 'wrapup-hide-closed', key: closedKey(c), swipeEnd: 'left' } }, '×'))))));
}

let menuOpen = null;

function row(i) {
  const open = menuOpen === i.key;
  return h('li', { class: 'wrap-row', dir: 'ltr', data: { swipe: i.key, flip: `wrap-${i.key}` } },
    h('div', { class: 'wrap-row__under wrap-row__under--right', 'aria-hidden': 'true' }, h('span', { class: 'wrap-row__icon' }, '→'), 'Tomorrow'),
    h('div', { class: 'wrap-row__under wrap-row__under--left', 'aria-hidden': 'true' }, 'Dismiss', h('span', { class: 'wrap-row__icon' }, '×')),
    h('div', { class: 'wrap-row__front', data: { swipeFront: '' } },
    h('div', { class: 'wrap-row__text' },
      userText('span', i.title, { class: 'wrap-row__title' }),
      userText('span', i.why, { class: ['wrap-row__why', i.due && i.due <= localDate() && 'is-due'] })),
    h('button', { type: 'button', class: 'wrap-row__go is-primary', data: { action: 'wrapup-act', key: i.key } }, i.button),
    h('div', { class: 'wrap-row__more' },
      h('button', {
        type: 'button', class: 'icon-btn wrap-row__dots', 'aria-expanded': String(open),
        'aria-label': `More for ${i.title}`, data: { action: 'wrapup-menu', key: i.key },
      }, '⋯'),
      h('div', { class: 'wrap-row__menu', hidden: !open },
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'wrapup-hide', key: i.key, until: 'tomorrow', swipeEnd: 'right' } }, 'Tomorrow'),
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'wrapup-hide', key: i.key, until: 'always', swipeEnd: 'left' } }, 'Dismiss')))));
}

export async function wrapupView({ now = Date.now() } = {}) {
  const { items, actions, closed } = await wrapupNow(now);
  const done = doneLine(doneToday(actions, now));
  const sub = items.length ? [h('span', { class: 'wrapup__count' }, `${items.length} ${items.length === 1 ? 'thing' : 'things'}`), ' · due today first'] : null;
  return h('section', { class: 'wrapup stack', 'aria-labelledby': 'wrapup-title' },
    h('header', { class: 'wrapup__head' },
      h('a', { class: 'wrapup__back small', href: '#/ai' }, '‹ Mullo AI'),
      h('h1', { class: 'wrapup__title', id: 'wrapup-title' }, 'Today’s wrap-up'),
      sub ? h('span', { class: 'muted small' }, sub) : null),
    items.length
      ? h('ul', { class: 'wrap-list', data: { flip: 'wrap-list', flipMode: 'size' } }, items.map(row))
      : h('p', { class: 'wrapup__clear', data: { say: 'Nothing waiting' } }, '✓ Nothing waiting. All clear for today.'),
    items.length ? h('p', { class: 'wrapup__hint' }, 'Swipe left to dismiss · right for tomorrow') : null,
    done ? h('p', { class: 'wrapup__done' }, done) : null,
    closedView(closed),
    items.length || closed.length ? h('button', { type: 'button', class: 'wrapup__clear-rest', data: { action: 'wrapup-clear' } }, 'Clear the rest') : null);
}

export function wrapupCard(items) {
  if (!items.length) return null;
  return h('a', { class: 'card ai-strip', href: HASH },
    h('span', { class: 'ai-strip__name' }, 'Mullo AI'),
    h('span', { class: 'ai-strip__line' },
      h('span', { class: 'ai-strip__count' }, `${items.length} waiting for you`),
      h('span', { class: 'muted small' }, ` · ${countsLine(items)}`)),
    h('span', { class: 'set-row__chev', 'aria-hidden': 'true' }, '›'));
}

export async function draftView(id) {
  const task = await getAction(id);
  const d = draftOf(task);
  const back = h('a', { class: 'wrapup__back small', href: HASH }, '‹ Wrap-up');
  if (!d || !['open', 'in_progress'].includes(task.status)) {
    return h('section', { class: 'wrapup stack' }, back, h('h1', { class: 'wrapup__title' }, 'Draft'),
      h('p', { class: 'muted' }, task && !['open', 'in_progress'].includes(task.status) ? 'That one is done.' : 'That draft is gone.'));
  }
  const rec = task.recording_id ? (await listRecordings()).find((r) => r.id === task.recording_id) : null;
  const field = (name, attrs) => ({ ...attrs, dir: 'auto', data: { action: 'task-draft-edit', on: 'change', id, field: name } });
  const shared = task.payload.draft.shared_at;
  return h('section', { class: 'wrapup stack', 'aria-labelledby': 'draft-title' },
    back,
    h('h1', { class: 'wrapup__title', id: 'draft-title' }, d.kind === 'email' ? 'Email draft' : 'Message draft'),
    h('div', { class: 'card stack wrap-draft' },
      d.kind === 'email' ? h('label', { class: 'task-draft__line' }, h('span', { class: 'muted small' }, 'To'),
        h('input', field('to', { type: 'email', class: 'task-draft__to', value: d.to, placeholder: 'Address (not in the note)', autocomplete: 'off' }))) : null,
      d.kind === 'email' ? h('label', { class: 'task-draft__line' }, h('span', { class: 'muted small' }, 'Subject'),
        h('input', field('subject', { type: 'text', class: 'task-draft__subject', value: d.subject ?? '' }))) : null,
      h('textarea', field('body', { class: 'task-draft__body', rows: 9, 'aria-label': 'The draft' }), d.body)),
    h('p', { class: 'muted small' }, [fromNote(rec, localDate()), 'tap the text to edit'].filter(Boolean).join(' · ')),
    shared
      ? h('div', { class: 'wrap-draft__sent row', data: { say: 'Shared. Was it sent?' } },
        h('span', null, 'Sent?'),
        h('button', { type: 'button', class: 'btn btn--primary btn--small', data: { action: 'wrapup-draft-sent', id } }, 'Yes, sent'),
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'wrapup-draft-later', id } }, 'Not yet'))
      : null,
    h('div', { class: 'row wrap-draft__go' },
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'wrapup-draft-copy', id } }, 'Copy'),
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'wrapup-draft-share', id } }, 'Share…')),
    h('p', { class: 'muted small' }, 'Mullo can’t send it. Copy it, or share it to Gmail, WhatsApp or Messages.'));
}

async function hideKeys(keys, until) {
  const today = localDate();
  const value = until === 'tomorrow' ? addDays(today, 1) : '*';
  const before = getSettings().wrapupHidden;
  updateSettings({ wrapupHidden: hide(before, keys, value, today) });
  return before;
}

async function itemOf(key) {
  return (await wrapupNow()).items.find((i) => i.key === key) ?? null;
}

let undoTo = null;
let undoFeed = null;

export const actions = {
  async 'wrapup-act'(el) {
    const i = await itemOf(el.dataset.key);
    if (!i) { ctx.refresh({ force: true }); return; }
    el.disabled = true;
    let res = { ok: true };
    if (i.act === 'review') { ctx.go(`${HASH}/draft/${encodeURIComponent(i.taskId)}`); return; }
    if (i.act === 'read') { await hideKeys([i.key], 'always'); ctx.go(`#/rec/${encodeURIComponent(i.recId)}`); return; }
    if (i.act === 'sent') {
      const task = await getAction(i.taskId);
      res = task ? await setActionStatus(task, 'done', { reason: 'sent from its draft' }) : { ok: false, error: 'That to-do is gone.' };
    } else if (i.act === 'close') {
      res = await applyProposal(i.recId, i.proposalId, { taskIds: [i.taskId] });
    } else if (i.act === 'repeat') {
      res = await answerRepeat(i.recId, i.repeatId, 'yes');
    }
    if (res.ok === false) ctx.toast(res.error ?? 'It changed meanwhile - try again.', { error: true });
    ctx.refresh({ force: true });
  },

  'wrapup-menu'(el) {
    menuOpen = menuOpen === el.dataset.key ? null : el.dataset.key;
    ctx.refresh({ force: true });
  },

  async 'wrapup-hide'(el) {
    menuOpen = null;
    undoTo = await hideKeys([el.dataset.key], el.dataset.until);
    ctx.toast(el.dataset.until === 'tomorrow' ? 'Moved to tomorrow' : 'Dismissed', { action: { name: 'wrapup-undo', label: 'Undo' } });
    ctx.refresh({ force: true });
  },

  async 'wrapup-hide-closed'(el) {
    undoTo = await hideKeys([el.dataset.key], 'always');
    undoFeed = getSettings().mulloAiDismissed;
    dismissFeed([el.dataset.key]);
    ctx.toast('Dismissed', { action: { name: 'wrapup-undo', label: 'Undo' } });
    ctx.refresh({ force: true });
  },

  async 'wrapup-clear'() {
    const { items, closed } = await wrapupNow();
    const keys = [...items.map((i) => i.key), ...closed.map(closedKey)];
    if (!keys.length) return;
    undoTo = await hideKeys(keys, 'always');
    undoFeed = getSettings().mulloAiDismissed;
    dismissFeed(closed.map(closedKey));
    ctx.toast(`Cleared ${keys.length}`, { action: { name: 'wrapup-undo', label: 'Undo' } });
    ctx.refresh({ force: true });
  },

  'wrapup-undo'() {
    if (!undoTo) return;
    updateSettings({ wrapupHidden: undoTo, ...(undoFeed ? { mulloAiDismissed: undoFeed } : {}) });
    undoTo = null;
    undoFeed = null;
    ctx.refresh({ force: true });
  },

  async 'wrapup-draft-copy'(el) {
    const d = draftOf(await getAction(el.dataset.id));
    if (!d) return;
    const copied = await copyText(draftAsText(d));
    if (!copied) { ctx.toast('Couldn’t copy here', { error: true }); return; }
    await markDraftShared(el.dataset.id);
    ctx.toast('Copied - paste it into Gmail or any app');
    ctx.refresh({ force: true });
  },

  async 'wrapup-draft-share'(el) {
    const task = await getAction(el.dataset.id);
    const d = draftOf(task);
    if (!d) return;
    const result = await shareText(d.subject || task.label, d.kind === 'email' && d.subject ? d.body : draftAsText(d));
    if (result === 'failed' || result === 'cancelled') return;
    await markDraftShared(el.dataset.id);
    if (result === 'copied') ctx.toast('Copied - paste it into Gmail or any app');
    ctx.refresh({ force: true });
  },

  async 'wrapup-draft-sent'(el) {
    const task = await getAction(el.dataset.id);
    if (task && ['open', 'in_progress'].includes(task.status)) {
      const res = await setActionStatus(task, 'done', { reason: 'sent from its draft' });
      if (res.ok === false) { ctx.toast('That changed meanwhile - refreshed.', { error: true }); ctx.refresh({ force: true }); return; }
    }
    ctx.go(HASH);
  },

  'wrapup-draft-later'() { ctx.go(HASH); },

  async 'wrapup-undo-close'(el) {
    el.disabled = true;
    const res = await undoProposal(el.dataset.rec, el.dataset.proposal);
    if (res?.ok === false) ctx.toast(res.error ?? 'It changed meanwhile.', { error: true });
    ctx.refresh({ force: true });
  },
};
