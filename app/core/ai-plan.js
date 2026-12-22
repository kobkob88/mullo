import { disk } from './disk.js';
import { emit } from './bus.js';

const KEY = 'echo:ai-plan';

export function aiOpenFor(job, { legalWaits = false, viaMullo = true, signedIn = false, consented = false, proKey = false, planActive = false, paysOwn = false, thinksOwn = false, onPhone = false } = {}) {
  if (legalWaits) return false;
  if (!viaMullo) return true;
  if (!signedIn || !consented) return false;
  const ownPays = job === 'transcribe' ? paysOwn || (thinksOwn && onPhone) : thinksOwn;
  return Boolean(ownPays || proKey || planActive);
}

export function knownPlan(userId) {
  const saved = userId ? disk.get(KEY, null) : null;
  return saved?.userId === userId ? saved : null;
}

export function rememberPlan(userId, me) {
  if (!userId || !me?.plan) return;
  const keep = ['plan', 'tier', 'store', 'active', 'capped', 'minutesUsed', 'minutesAllowed', 'periodEnd', 'resetsAt', 'admin', 'legal', 'aiMonth', 'trialMaxMinutes', 'trialEveryMonth', 'questionsUsed', 'questionsAllowed', 'trialOffer', 'trialEndsAt', 'closing', 'credit', 'trialHolds', 'owner', 'adminCan', 'confirmLongMinutes', 'dictate', 'teach', 'effects', 'tags'];
  const next = { userId, at: Date.now(), ...Object.fromEntries(keep.filter((k) => me[k] !== undefined).map((k) => [k, me[k]])) };
  const before = disk.get(KEY, null);
  disk.set(KEY, next);
  const legalMoved = before?.legal?.current !== next.legal?.current || before?.legal?.accepted !== next.legal?.accepted;
  const capMoved = (before?.trialMaxMinutes ?? 0) !== (next.trialMaxMinutes ?? 0);
  const offerState = (p) => (p?.trialOffer ? `${p.trialOffer.held ? 'held' : ''}${p.trialOffer.email ? 'email' : ''}on` : '');
  const offerMoved = offerState(before) !== offerState(next);
  const closingMoved = (before?.closing?.date ?? null) !== (next.closing?.date ?? null);
  if (before?.userId !== userId || before.plan !== next.plan || before.tier !== next.tier || before.active !== next.active || legalMoved || capMoved || offerMoved || closingMoved) emit('ai-plan', next);
  const minutesMoved = (before?.confirmLongMinutes ?? null) !== (next.confirmLongMinutes ?? null)
    || before?.minutesUsed !== next.minutesUsed || before?.minutesAllowed !== next.minutesAllowed;
  if (minutesMoved) emit('plan-minutes', next);
}

export function forgetPlan() { disk.remove(KEY); }

export function noteQuestions(out) {
  const saved = disk.get(KEY, null);
  if (!saved || !Number.isFinite(out?.questionsUsed)) return;
  disk.set(KEY, { ...saved, questionsUsed: out.questionsUsed, questionsAllowed: out.questionsAllowed ?? null });
}

export function questionsLine(p) {
  if (!Number.isFinite(p?.questionsUsed) || !(p.questionsAllowed > 0)) return null;
  const once = p.plan === 'trial' && !p.trialEveryMonth;
  return `Questions: ${n(p.questionsUsed)} of ${n(p.questionsAllowed)}${once ? '' : ' this month'}`;
}

export const ASK_LIMIT_CODE = 'ask_limit';

export function minutesLeft(p) {
  if (!p?.minutesAllowed) return null;
  return Math.max(0, p.minutesAllowed - (p.minutesUsed ?? 0));
}

export function planLeft(p) {
  if (!['trial', 'pro', 'free', 'max'].includes(p?.plan)) return null;
  if (p.plan !== 'trial' && !p.active && !p.capped) return 0;
  const left = minutesLeft(p);
  if (left === null) return p.plan === 'trial' ? 0 : 1;
  return left / p.minutesAllowed;
}

export const planLow = (p) => planLeft(p) !== null && planLeft(p) < 0.2;

const n = (x) => Number(x).toLocaleString('en-US');

export function givenUntil(p) {
  if (!p?.until) return 'Given by Mullo: nothing to pay.';
  const day = new Date(p.until * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  return `Given by Mullo until ${day}: nothing to pay. After that, the AI stops unless you start Mullo Pro.`;
}

export function untilWords(p) {
  return p?.resetsAt ? dayWords(p.resetsAt) : 'the 1st';
}
export const dayWords = (sec) => new Date(sec * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
export function backOnWords(p) {
  return `on ${untilWords(p)}`;
}

export function planLine(p) {
  if (!p) return 'Checking your plan…';
  if (p.plan === 'pro' || p.plan === 'free' || p.plan === 'max') {
    const name = p.plan === 'pro' && p.tier === 'max' ? 'Mullo Max' : { pro: 'Mullo Pro', free: 'Free Mullo Pro', max: 'Free Mullo Max' }[p.plan];
    if (p.capped) return `${name} · this month's AI minutes are used, back ${backOnWords(p)}`;
    if (!p.active) return `${name} · not active`;
    const left = minutesLeft(p);
    return left === null ? name : `${name} · ${n(left)} of ${n(p.minutesAllowed)} AI minutes left this month`;
  }
  if (p.plan === 'trial') {
    const left = minutesLeft(p) ?? 0;
    const ends = p.trialEndsAt ? ` · ends ${dayWords(p.trialEndsAt)}` : '';
    if (p.active) return `Free trial · ${n(left)} of ${n(p.minutesAllowed)} AI minutes left${p.trialEveryMonth ? ' this month' : ''}${ends}`;
    if (p.trialEndsAt && Date.now() >= p.trialEndsAt * 1000) return 'Free trial · ended';
    return p.trialEveryMonth ? `Free trial · used up, back ${backOnWords(p)}` : 'Free trial · used up';
  }
  return 'No AI on this account yet';
}

export function trialCapMs(p) {
  return p?.plan === 'trial' && p.trialMaxMinutes > 0 ? p.trialMaxMinutes * 60_000 : null;
}

export const CAP_SOON_MS = 5 * 60_000;
export function capWarning(elapsedMs, capMs) {
  if (!capMs) return 'none';
  if (elapsedMs >= capMs) return 'over';
  return capMs > CAP_SOON_MS && elapsedMs >= capMs - CAP_SOON_MS ? 'soon' : 'none';
}

export function minutesLeftWords(p) {
  if (p?.plan !== 'trial') return 'AI minutes left this month';
  return p.trialEveryMonth ? 'free AI minutes left this month' : 'free AI minutes left';
}

export const TRIAL_LENGTH_CODE = 'trial_length';
export const trialLengthText = (minutes) => `Free minutes cover recordings up to ${minutes} min. Mullo Pro does long meetings.`;
