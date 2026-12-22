import { h } from './dom.js';
import { recipients, giveAiConsent, askLater } from '../core/ai-consent.js';

const WHO = {
  mullo: 'AI services working for Mullo, on paid terms that don\'t let them train their models on it',
  openai: 'OpenAI, with your own OpenAI key',
  anthropic: 'Anthropic\'s Claude, with your own Claude key',
  soniox: 'Soniox, with your own Soniox key (your recordings, for the transcript)',
  elevenlabs: 'ElevenLabs, with your own ElevenLabs key (your recordings, for the transcript)',
};

export function aiConsentCard({ userId, provider, to = recipients(provider), server }) {
  return h('section', { class: 'card stack legal-update', 'aria-label': 'Permission to use AI' },
    h('h2', { class: 'legal-update__title' }, 'Mullo uses AI on your recordings'),
    h('p', { class: 'small' }, 'To write transcripts, summaries, tasks and drafts, and to answer your questions, Mullo sends your recordings and notes through Mullo\'s server to:'),
    h('ul', { class: 'small' }, to.map((who) => h('li', null, WHO[who]))),
    to.includes('mullo') ? h('p', { class: 'muted small' }, 'Mullo deletes the audio once it\'s transcribed. More about them: ',
      h('a', { href: `${server}/service-providers`, data: { action: 'open-legal', page: 'service-providers' } }, 'Service providers'), '.') : null,
    h('p', { class: 'muted small' }, 'Without it, recordings still save on this phone with a simple summary, and nothing is sent. ',
      h('a', { href: `${server}/privacy`, data: { action: 'open-legal', page: 'privacy' } }, 'Privacy Policy')),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'ai-consent-yes', user: userId, to: to.join('+') } }, 'Allow'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'ai-consent-later' } }, 'Not now')));
}

export const actions = {
  'ai-consent-yes'(el) { giveAiConsent(el.dataset.user, String(el.dataset.to ?? '').split('+').filter(Boolean)); },
  'ai-consent-later'() { askLater(); },
};
