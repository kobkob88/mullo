import { disk } from './disk.js';
import { emit } from './bus.js';

const KEY = 'echo:ai-consent';

export function recipients(provider = 'gemini') {
  if (provider === 'openai') return ['openai'];
  if (provider === 'anthropic') return ['mullo', 'anthropic'];
  return ['mullo'];
}

const ORDER = ['mullo', 'openai', 'anthropic', 'soniox', 'elevenlabs'];
const companyOf = (provider) => (ORDER.includes(provider) && provider !== 'mullo' ? provider : 'mullo');
export function recipientsFor({ transcript = null, text = null } = {}) {
  const to = new Set([companyOf(transcript), companyOf(text)]);
  return ORDER.filter((who) => to.has(who));
}

const tag = (who) => (Array.isArray(who) ? who : recipients(who)).join('+');

export function aiConsented(userId, who) {
  if (!userId) return false;
  return disk.get(KEY, {})?.[userId]?.to === tag(who);
}

export function giveAiConsent(userId, who) {
  if (!userId) return;
  disk.set(KEY, { ...disk.get(KEY, {}), [userId]: { to: tag(who), at: new Date().toISOString() } });
  emit('ai-consent', true);
}

let later = false;
export const askLater = () => { later = true; emit('ai-consent', false); };
export const askingNow = () => !later;
