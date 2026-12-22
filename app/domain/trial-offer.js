import { mulloAccount } from '../core/account.js';
import { knownPlan, rememberPlan, dayWords } from '../core/ai-plan.js';
import { aiAccount } from './pipeline.js';
import { ownKeys, transcriptKey, textKey } from '../core/own-ai.js';

const n = (x) => Number(x).toLocaleString('en-US');

const viaMullo = (config) => (config?.aiPlan === 'account' || config?.aiPlan === 'pro') && typeof config?.bridgeUrl === 'string';

export function ownKeyPays(config) {
  if (!viaMullo(config)) return false;
  const keys = ownKeys(config);
  return Boolean(transcriptKey(keys) && textKey(keys));
}
export function ownKeyThinks(config) {
  return Boolean(viaMullo(config) && textKey(ownKeys(config)));
}

export function claimCardState({ signedIn, plan, ownKey }) {
  const offer = plan?.trialOffer;
  const offered = Boolean(signedIn && !ownKey && plan?.plan === 'none' && offer?.minutes > 0);
  if (!offered) return { show: false };
  const wait = offer.email ? 'email' : offer.held ? 'held' : null;
  return wait ? { show: false, minutes: offer.minutes, days: offer.days ?? 0, wait } : { show: true, minutes: offer.minutes, days: offer.days ?? 0 };
}

export const HELD_WORDS = 'Your free minutes are being checked. This usually takes less than a day.';
export const EMAIL_WORDS = 'Free minutes need a regular email address.';
export const waitWords = (wait) => (wait === 'email' ? EMAIL_WORDS : wait === 'held' ? HELD_WORDS : null);

export function noAiReason({ signedIn, offer }) {
  if (!signedIn) return 'sign-in';
  if (offer?.wait) return 'wait';
  return offer?.show ? 'claim' : 'plan';
}

export function giftWords({ minutes, days = 0 }) {
  const within = days > 0 ? ` Use them within ${n(days)} ${days === 1 ? 'day' : 'days'}.` : '';
  return `Your ${n(minutes)} free minutes are waiting.${within}`;
}

export function claimedWords(p) {
  return `${n(p.minutesAllowed)} minutes are yours${p.trialEndsAt ? `, until ${dayWords(p.trialEndsAt)}` : ''}`;
}

export async function claimTrial(workerUrl) {
  const acct = mulloAccount();
  const user = acct.user();
  if (!user) throw new Error('Sign in to Mullo first.');
  const report = await acct.server(workerUrl, '/api/trial/claim', {});
  let me = null;
  try { me = await aiAccount(); } catch {  }
  const known = knownPlan(user.id);
  const offer = report.trialHeld && known?.trialOffer ? { ...known.trialOffer, held: true } : undefined;
  rememberPlan(user.id, me ?? { ...known, ...report, trialOffer: offer });
  return report;
}
