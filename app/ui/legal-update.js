import { h } from './dom.js';
import { ctx } from './context.js';

let agreed = false;
const link = (page, title, server) => h('a', { href: `${server}/${page}`, data: { action: 'open-legal', page } }, title);

export function legalUpdateCard(legal, server) {
  return h('section', { class: 'card stack legal-update', 'aria-label': 'Privacy Policy and Terms updated' },
    h('h2', { class: 'legal-update__title' }, 'We updated our Privacy Policy and Terms'),
    legal.changes ? h('p', { class: 'small' }, legal.changes) : null,
    h('p', { class: 'muted small' }, 'Mullo\'s AI waits until you accept. Recording and your notes on this device carry on.'),
    h('div', { class: 'legal-tick' },
      h('input', { type: 'checkbox', id: 'legal-update', checked: agreed, data: { action: 'legal-update-tick' } }),
      h('label', { for: 'legal-update' },
        'I have read the ', link('privacy', 'Privacy Policy', server), ' and agree to the ', link('terms', 'Terms of Service', server), '.')),
    h('button', {
      type: 'button', class: 'btn btn--primary', disabled: !agreed,
      data: { action: 'legal-update-accept', version: legal.current, gate: 'legal-update' },
    }, 'Accept'));
}

export const actions = {
  'legal-update-tick'(el) {
    agreed = el.checked;
    for (const button of document.querySelectorAll('[data-gate="legal-update"]')) button.disabled = !agreed;
  },
  async 'legal-update-accept'(el) {
    if (!agreed) return;
    el.disabled = true;
    try {
      await ctx.acceptLegal(el.dataset.version);
      agreed = false;
      ctx.toast('Thanks. Mullo\'s AI is on again.');
    } catch (err) {
      ctx.toast(err.message, { error: true });
      el.disabled = false;
    }
  },
};
