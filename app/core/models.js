import { mulloAccount } from './account.js';
import { disk } from './disk.js';

export const TIER_LABEL = { trial: 'Trial', standard: 'Pro', max: 'Max' };

export const loadModels = (workerUrl) => mulloAccount().server(workerUrl, '/api/models');
export const pickModel = (workerUrl, id, agree = false) =>
  mulloAccount().server(workerUrl, '/api/models', { pick: id, ...(agree ? { agreeOpenAI: true } : {}) });

const AGREED = 'echo:openai-agreed';
export const isOpenAI = (id) => String(id ?? '').startsWith('gpt-');
export const openaiAgreed = (userId) => Boolean(userId && disk.get(AGREED, {})[userId]);
export function agreeToOpenAI(userId) {
  if (userId) disk.set(AGREED, { ...disk.get(AGREED, {}), [userId]: new Date().toISOString() });
}

export const lockedWords = (tier) => (tier === 'max' ? `${TIER_LABEL.max} models come with Mullo Max, coming soon.` : 'This model comes with Mullo Pro.');

export function pickerRows(report, { ownGemini = false } = {}) {
  if (!report?.models?.length) return [];
  return report.models.map((m) => ({ ...m, allowed: ownGemini || m.allowed, current: m.id === report.using }));
}

export function chosenModel(select) {
  const value = select?.value || null;
  return value && value !== select?.dataset?.usual ? value : null;
}
