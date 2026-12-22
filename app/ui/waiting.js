import { h, userText } from './dom.js';
import { ctx } from './context.js';
import { listedActions } from '../domain/actions.js';
import { waitingItems, waitingAnswer } from '../domain/waiting.js';
import { makeDraft } from '../domain/task-drafts.js';
import { localDate } from '../core/dates.js';
import { getSettings } from '../core/settings.js';

export const HASH = '#/ai/waiting';

function card(i) {
  const [yes, no] = i.third ? [['follow_up', 'Draft a follow-up'], ['stop', 'Stop asking']] : [['received', i.yes ?? 'Received'], ['not_yet', i.no ?? 'Not yet']];
  return h('li', { class: 'wait-card', data: { flip: `wait-${i.task}` } },
    ...(i.own
      ? [userText('p', i.title, { class: 'wait-card__text' }), h('span', { class: 'muted small' }, i.text)]
      : [userText('span', i.title, { class: 'wait-card__title' }), userText('p', i.text, { class: 'wait-card__text' })]),
    h('div', { class: 'wait-card__go' },
      h('button', { type: 'button', class: 'btn btn--primary btn--small', data: { action: 'waiting-answer', task: i.task, answer: yes[0] } }, yes[1]),
      h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'waiting-answer', task: i.task, answer: no[0] } }, no[1])));
}

export async function waitingView() {
  const items = waitingItems(await listedActions(), localDate(), { at: getSettings().afternoonAt });
  return h('section', { class: 'wrapup stack', 'aria-labelledby': 'waiting-title' },
    h('header', { class: 'wrapup__head' },
      h('a', { class: 'wrapup__back small', href: '#/ai' }, '‹ Mullo AI'),
      h('h1', { class: 'wrapup__title', id: 'waiting-title' }, 'Afternoon check'),
      items.length ? h('span', { class: 'muted small' }, h('span', { class: 'wrapup__count' }, `${items.length} quick ${items.length === 1 ? 'question' : 'questions'}`)) : null),
    items.length
      ? h('ul', { class: 'wait-list' }, items.map(card))
      : h('p', { class: 'wrapup__clear', data: { say: 'Nothing to check' } }, '✓ Nothing to check right now.'),
    items.some((i) => !i.own) ? h('p', { class: 'wrapup__hint' }, 'Or just say it: "only 4 came" keeps the other 2 open.') : null);
}

export const actions = {
  async 'waiting-answer'(el) {
    el.disabled = true;
    const res = await waitingAnswer(el.dataset.task, el.dataset.answer);
    if (res?.ok === false) { ctx.toast(res.error ?? 'It changed meanwhile - try again.', { error: true }); ctx.refresh({ force: true }); return; }
    if (el.dataset.answer === 'follow_up' && res.draftTask) {
      const made = await makeDraft(res.draftTask);
      ctx.toast(made.ok ? 'The follow-up is in your wrap-up' : 'Added a follow-up to-do. Draft it when you\'re online.');
    }
    ctx.refresh({ force: true });
  },
};
