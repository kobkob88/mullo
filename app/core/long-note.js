import { minutesLeft } from './ai-plan.js';

export const CONFIRM_LONG_DEFAULT = 120;
export const CONFIRM_LONG_CODE = 'confirm_long';
export const WAITING_FOR_OK = 'Waiting for your OK';

export function confirmLongMinutes(plan) {
  const n = Number(plan?.confirmLongMinutes);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : CONFIRM_LONG_DEFAULT;
}

export const noteMinutes = (ms) => Math.max(1, Math.ceil(ms / 60_000));

export function needsLongYes({ durationMs, plan = null }) {
  if (!(durationMs > 0)) return null;
  const minutes = noteMinutes(durationMs);
  const threshold = confirmLongMinutes(plan);
  const left = minutesLeft(plan);
  const overLength = threshold > 0 && durationMs > threshold * 60_000;
  const overHalf = left !== null && left > 0 && minutes > left / 2;
  return overLength || overHalf ? { minutes, left } : null;
}

export function confirmCapMs(plan) {
  const threshold = confirmLongMinutes(plan);
  const left = minutesLeft(plan);
  const caps = [threshold > 0 ? threshold * 60_000 : null, left !== null && left > 0 ? Math.floor(left / 2) * 60_000 : null]
    .filter((n) => Number.isFinite(n) && n > 0);
  return caps.length ? Math.min(...caps) : null;
}

export function lengthWords(ms) {
  const min = noteMinutes(ms);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

const n = (x) => Number(x).toLocaleString('en-US');

export function longAskText({ durationMs, plan = null }) {
  const minutes = noteMinutes(durationMs);
  const left = minutesLeft(plan);
  const head = `This note is ${lengthWords(durationMs)}.`;
  if (left === null) return `${head} Transcribing it uses about ${n(minutes)} of your plan’s minutes.`;
  const once = plan?.plan === 'trial' && !plan.trialEveryMonth;
  return `${head} Transcribing it uses about ${n(minutes)} of your ${n(left)} ${once ? 'free minutes left' : 'minutes left this month'}.`;
}

export const longHeldToast = (title, durationMs) => `“${title}” is long (${lengthWords(durationMs)}). Open it to transcribe.`;
