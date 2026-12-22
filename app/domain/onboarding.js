import { disk } from '../core/disk.js';

const KEY = 'echo:onboarding';

export function isDone(userId) {
  return Boolean(userId) && disk.get(KEY, {})[userId] === 'done';
}

export function markDone(userId) {
  if (!userId) return;
  disk.set(KEY, { ...disk.get(KEY, {}), [userId]: 'done' });
}

export function clearDone(userId) {
  if (!userId) return;
  const all = { ...disk.get(KEY, {}) };
  delete all[userId];
  disk.set(KEY, all);
}

export function previewOffer({ trialMinutes = 0, trialDays = 0, trialEveryMonth = false, trialsPaused = false } = {}) {
  if (!(trialMinutes > 0) || trialsPaused) return { show: false };
  return { show: true, minutes: trialMinutes, days: trialEveryMonth ? 0 : trialDays };
}

export function previewClaimed(offer, now) {
  return { minutesAllowed: offer.minutes, trialEndsAt: offer.days > 0 ? now + offer.days * 86_400 : null };
}

export function shouldWelcome({ signedIn, userId, hasRecordings, done }) {
  return Boolean(signedIn && userId && !hasRecordings && !done);
}

export function welcomeSteps({ offer = false } = {}) {
  return ['welcome', 'watch', ...(offer ? ['gift'] : []), 'note'];
}

const STARTS = new Set(['', '#', '#/', '#/library', '#/settings/account', '#/settings/mullo-account']);
export const mayWelcomeOn = (hash) => STARTS.has(hash ?? '');

export function moveGate() {
  let busy = false;
  return {
    start() { if (busy) return false; busy = true; return true; },
    end() { busy = false; },
  };
}

const LIBRARY = new Set(['', '#', '#/', '#/library']);
export function leaveBy({ to, below }) {
  return to === '#/library' && below != null && LIBRARY.has(below) ? 'back' : 'replace';
}
