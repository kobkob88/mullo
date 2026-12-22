import { h, userText } from '../dom.js';
import { ctx } from '../context.js';
import { billingPortal } from '../../domain/pipeline.js';
import { photoFor, shrinkPhoto, savePhoto, removePhoto } from '../../core/profile-photo.js';
import { keyWaitsForSignIn, mulloSignInHref } from '../../core/own-ai.js';
import { inAndroidApp, googleSignInAvailable, googleIdToken, appleSignInAvailable, appleIdToken, appleAuthCode, appleCodeAvailable, inPhoneApp, storeKind, storeProducts, storeManage, storeSellsMax } from '../../core/native.js';
import { account, mulloAccount, twoAccounts, signInNonce } from '../../core/account.js';
import { knownPlan, planLine, planLeft, planLow, givenUntil } from '../../core/ai-plan.js';
import { noteTicked } from '../../core/legal.js';
import { resetBeforeSignOut } from '../../domain/review-reset.js';
import { linkDevice, syncNow, retryNow, status as cloudStatus, clashes, clearClashes, clearJoined, forgetAccountCopy, useForeignHere, switchToThisAccount } from '../../core/cloud-sync.js';
import { timeOfDay, relativeDay, localDate } from '../../core/dates.js';
import { pushBeforeSignOut } from '../../domain/push.js';
import { storeReady, buyPlan, restorePlan } from '../../domain/store.js';
import { closingDate } from '../../domain/closing.js';
import { claimCardState, claimTrial, giftWords, claimedWords, ownKeyPays, waitWords, HELD_WORDS } from '../../domain/trial-offer.js';
import { answer, askAgain, group, linkRow, subpage, openOutside, loadMe, busy, mulloServer } from '../settings/kit.js';
import { hostOf } from '../settings/connections.js';
import { planUse } from './developers.js';

const PLAN_NAME = { pro: 'Mullo Pro', max: 'Mullo Max' };
const PLAN_LABEL = { trial: 'Trial', pro: 'Pro', max: 'Max' };
let storeRetryAt = 0;
let comparePlansOpen = false;
let subClaiming = false;
let subClaimProblem = null;
function planDate(sec) {
  const d = new Date(sec * 1000);
  const day = d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  return Math.abs(sec * 1000 - Date.now()) < 36 * 3600_000 ? `${day}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : day;
}
export const signIn = { step: 'email', email: '', confirmOut: false, confirmDelete: false, agreed: false };
export const mulloIn = { step: 'email', email: '', confirmOut: false, agreed: false };
export function currentPlan() {
  const user = mulloAccount().user();
  return user ? knownPlan(user.id) : null;
}

export function planBadge(p) {
  if (p?.plan === 'trial') return 'Trial';
  if (p?.plan === 'pro' && p.tier === 'max' && p.active) return 'Max';
  if ((p?.plan === 'pro' || p?.plan === 'free') && p.active) return 'Pro';
  if (p?.plan === 'max' && p.active) return 'Max';
  return null;
}

export function avatar(name) {
  const photo = photoFor(account().user()?.id);
  return photo
    ? h('img', { class: 'profile__avatar profile__avatar--photo', src: photo, alt: '' })
    : h('span', { class: 'profile__avatar', 'aria-hidden': 'true' }, (name ?? '?').slice(0, 1).toUpperCase());
}

export function planRing(p, inner) {
  const left = planLeft(p);
  if (left === null) return h('span', { class: 'ring ring--none' }, inner);
  const kind = left === 0 ? 'empty' : planLow(p) ? 'low' : 'ok';
  return h('span', { class: `ring ring--${kind} ring--${Math.round(left * 10) * 10}`, title: planLine(p) }, inner);
}

export function subscriptionSubtitle() {
  const p = currentPlan();
  if (!p) {
    if (mulloAccount().user()) return 'Checking your plan…';
    return keyWaitsForSignIn(ctx.config, false) ? 'Sign in to Mullo to keep using your key' : 'Sign in to see your plan';
  }
  if (p.plan === 'pro') return (storeReady() && p.store !== storeKind()) || p.store === 'given' ? planLine(p) : `${planLine(p)} · manage payments`;
  return planLine(p);
}

export function subscriptionPage() {
  if (!mulloAccount().user()) {
    return subpage('Subscription',
      h('div', { class: 'card stack' },
        h('p', { class: 'small' }, keyWaitsForSignIn(ctx.config, false)
          ? 'Sign in to Mullo to keep using your key.'
          : 'Sign in to see your plan and get Mullo Pro.'),
        h('a', { class: 'btn btn--primary', href: mulloSignInHref(ctx.config) }, 'Sign in')));
  }
  const asked = answer('me', loadMe);
  const me = asked.value ?? null;
  const problem = asked.error?.message ?? null;
  const p = me ?? currentPlan();
  const kind = storeReady() ? storeKind() : null;
  const apple = kind === 'apple';
  const plans = kind ? answer('store-products', storeProducts).value : null;
  if (!plans?.error) storeRetryAt = 0;
  else if (!storeRetryAt) storeRetryAt = Date.now() + 15_000;
  else if (Date.now() > storeRetryAt) { storeRetryAt = Date.now() + 15_000; askAgain('store-products'); }
  const buyButton = (plan, primary) => {
    const price = plans?.plans?.[plan]?.price;
    return h('button', { type: 'button', class: primary ? 'btn btn--primary' : 'btn', data: { action: 'store-buy', plan }, disabled: !price },
      price ? `Get ${PLAN_NAME[plan]} · ${price} a month` : `Get ${PLAN_NAME[plan]}`);
  };
  const storeTerms = () => [
    plans?.error ? h('p', { class: 'muted small' }, plans.error) : null,
    h('p', { class: 'muted small' }, apple
      ? 'Paid with your Apple ID. Renews monthly until you cancel.'
      : 'Paid through Google Play. Renews monthly until you cancel.'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'store-restore' } }, apple ? 'Restore Purchases' : 'Restore purchases'),
      h('a', { href: `${mulloServer()}/terms`, data: { action: 'open-legal', page: 'terms' } }, 'Terms'),
      h('a', { href: `${mulloServer()}/privacy`, data: { action: 'open-legal', page: 'privacy' } }, 'Privacy')),
  ];
  const closing = Boolean(closingDate(p));
  const getPro = closing ? h('p', { class: 'muted small' }, 'Mullo is closing, so new subscriptions are no longer sold.')
    : kind
    ? [h('div', { class: 'row' }, buyButton('pro', true), plans?.plans?.max || storeSellsMax() ? buyButton('max', false) : null), ...storeTerms()]
    : inAndroidApp() ? null
      : h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'sub-checkout', plan: 'pro' } }, 'Get Mullo Pro'),
        h('button', { type: 'button', class: 'btn', data: { action: 'sub-checkout', plan: 'max' } }, 'Get Mullo Max'));
  const switchButton = (plan) => {
    const to = plan.tier === 'max' ? 'pro' : 'max';
    const price = plans?.plans?.[to]?.price;
    return h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'store-buy', plan: to }, disabled: !price },
      price ? `Switch to ${PLAN_NAME[to]} · ${price} a month` : `Switch to ${PLAN_NAME[to]}`);
  };
  const catalog = me?.catalog ?? p?.catalog ?? null;
  const comparison = () => {
    if (closing || !catalog) return null;
    const n = (x) => Number(x).toLocaleString();
    const current = p?.plan === 'trial' ? 'trial' : p?.plan === 'pro' ? (p.tier === 'max' ? 'max' : 'pro') : null;
    const trialMinutes = p?.plan === 'trial' ? p.minutesAllowed : catalog.trialMinutes;
    const cols = [trialMinutes > 0 && 'trial', 'pro', (!kind || storeSellsMax()) && 'max'].filter(Boolean);
    const price = (c) => (c === 'trial' ? 'Free' : plans?.plans?.[c]?.price ? `${plans.plans[c].price} a month` : '-');
    const rows = [
      ['Transcripts, summaries, tasks and Ask', { trial: 'Yes', pro: 'Yes', max: 'Yes' }],
      ['AI minutes', { trial: `${n(trialMinutes)}, once`, pro: `${n(catalog.monthlyMinutes)} a month`, max: `${n(catalog.maxMonthlyMinutes ?? catalog.monthlyMinutes)} a month` }],
      ['Summary models', { trial: 'Mullo\'s default', pro: 'A choice of models', max: 'A choice, plus Mullo\'s best' }],
      ...(kind && plans?.plans ? [['Price', Object.fromEntries(cols.map((c) => [c, price(c)]))]] : []),
    ];
    const toggle = h('button', {
      type: 'button', class: 'btn btn--small btn--ghost', 'aria-expanded': String(comparePlansOpen), data: { action: 'compare-plans' },
    }, comparePlansOpen ? 'Hide the comparison' : 'Compare plans');
    if (!comparePlansOpen) return toggle;
    return [toggle, h('div', { class: 'plans' }, h('table', null,
      h('caption', { class: 'visually-hidden' }, 'The plans compared'),
      h('thead', null, h('tr', null, h('td', null),
        cols.map((c) => h('th', { scope: 'col', class: c === current ? 'is-current' : null }, `${PLAN_LABEL[c]}${c === current ? ' (yours)' : ''}`)))),
      h('tbody', null, rows.map(([label, v]) => h('tr', null, h('th', { scope: 'row' }, label), cols.map((c) => h('td', null, v[c]))))))) ];
  };
  let body;
  if (!p) body = h('p', { class: 'muted small' }, problem ?? 'Checking your plan…');
  else if (p.plan === 'pro' && !p.active && !p.capped && p.status === 'canceled') {
    const ended = p.periodEnd ? planDate(p.periodEnd) : null;
    body = [
      h('p', null, `${p.tier === 'max' ? 'Mullo Max' : 'Mullo Pro'} · ended`),
      ended ? h('p', { class: 'muted small' }, `Ended on ${ended}. Recordings still save here with an offline summary.`) : null,
      comparison(), getPro,
    ];
  } else if (p.plan === 'pro') {
    const renews = p.periodEnd ? planDate(p.periodEnd) : null;
    const name = p.tier === 'max' ? 'Mullo Max' : 'Mullo Pro';
    const cancelled = p.active && p.renews === false;
    const next = p.active && p.nextTier && p.nextTier !== p.tier ? PLAN_NAME[p.nextTier] : null;
    body = [
      h('p', null, p.active || p.capped ? planLine(p) : `${name} · ${p.status ?? 'not active'}`),
      planUse(p),
      renews ? h('p', { class: 'muted small' }, !p.active ? `Unpaid since ${renews}.`
        : cancelled ? `Cancelled: ${name} stays on until ${renews}, then ends.`
          : next ? `${name} until ${renews}, then ${next}.`
            : `Paid through ${renews}. It renews by itself until you cancel.`) : null,
      p.store === 'given' ? null : comparison(),
      ...(p.store === 'apple'
        ? (apple
          ? [next ? h('p', { class: 'small' }, `To stay on ${name}, pick it in Manage in the App Store.`) : null,
            h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'store-manage' } }, 'Manage in the App Store'),
            h('p', { class: 'muted small' }, 'Switch plans or cancel there.')]
          : [h('p', { class: 'muted small' }, 'Bought on your iPhone. Manage it there: Settings, your name, Subscriptions.')])
        : p.store === 'google'
          ? (apple
            ? [h('p', { class: 'muted small' }, 'Bought on Google Play: manage it in the Play Store on your Android phone.')]
            : [kind === 'google' && p.active && !cancelled && !closing ? switchButton(p) : null,
              h('button', { type: 'button', class: kind === 'google' && !cancelled ? 'btn' : 'btn btn--primary', data: { action: 'play-manage' } },
                cancelled ? 'Resubscribe in Google Play' : 'Manage in Google Play'),
              h('p', { class: 'muted small' }, 'Bought on Google Play. If you cancel, it stays on until the paid month ends.')])
        : p.store === 'given'
          ? [h('p', { class: 'muted small' }, 'Given to you by Mullo: nothing to pay or manage.')]
        : apple || inAndroidApp()
          ? []
          : [h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'sub-portal' } }, 'Manage payments'),
            h('p', { class: 'muted small' }, 'Change your card, switch plans, see invoices or cancel, on Stripe, our payment provider.')]),
    ];
  } else if (p.plan === 'free' || p.plan === 'max') {
    body = [h('p', null, planLine(p)), planUse(p), h('p', { class: 'muted small' }, givenUntil(p)), comparison(), getPro];
  } else if (p.plan === 'trial') {
    body = [h('p', null, planLine(p)), planUse(p), h('p', { class: 'muted small' }, 'When the free minutes run out, Mullo Pro keeps the AI on.'), comparison(), getPro];
  } else {
    const offer = claimCardState({ signedIn: true, plan: p, ownKey: ownKeyPays(ctx.config) });
    body = [h('p', null, 'No AI on this account yet.'), h('p', { class: 'muted small' }, 'Recordings save with an offline summary. Mullo Pro adds the AI.'),
      offer.show ? [
        h('p', null, giftWords(offer)),
        h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'sub-claim' }, disabled: subClaiming }, subClaiming ? 'Claiming…' : 'Claim them'),
        subClaimProblem ? h('p', { class: 'notice notice--alert', role: 'alert' }, subClaimProblem) : null,
      ] : offer.wait ? h('p', { class: 'muted small' }, waitWords(offer.wait)) : null,
      comparison(), getPro];
  }
  return subpage('Subscription',
    p?.viewAs ? h('p', { class: 'notice' }, 'Admin: your account is trying a plan. Back to the real one in Settings, Admin, Try a plan.') : null,
    h('div', { class: 'card stack' }, h('h2', { class: 'card__title' }, 'Your plan'), body),
    problem && me === null && p ? h('p', { class: 'notice' }, problem) : null);
}

function photoCard(user) {
  const has = Boolean(photoFor(user.id));
  return h('div', { class: 'card stack account__photo' },
    planRing(currentPlan(), avatar(user.email)),
    h('div', { class: 'row' },
      h('label', { class: 'btn' }, has ? 'Change photo' : 'Add a photo',
        h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', data: { action: 'photo-pick' } })),
      has ? h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'photo-remove' } }, 'Remove') : null),
    h('p', { class: 'muted small' }, 'Shows on every device you sign in on.'));
}

async function copyCard() {
  const s = cloudStatus();
  if (s.state === 'other') {
    return h('div', { class: 'notice stack' },
      h('p', null, 'This phone\'s notes sync with a different account, not this one.'),
      h('p', { class: 'small' }, 'Sign in with that account, or sync this phone with this one.'),
      h('button', { type: 'button', class: 'btn btn--small', data: { action: 'cloud-switch' } }, 'Sync with this account'));
  }
  if (s.state === 'off') {
    return h('div', { class: 'card stack' },
      h('h2', { class: 'card__title' }, 'Syncing with your account'),
      h('p', { class: 'small' }, 'Starting… Your notes and your account now sync both ways. No other account can see them.'),
      h('button', { type: 'button', class: 'btn', data: { action: 'cloud-link' } }, 'Start syncing'));
  }
  const waiting = s.pending + s.audioPending;
  if (!s.pulling && !s.running && !s.error && !waiting && !s.stuck && !s.clashes && !s.joined && !s.foreign) return null;
  let line;
  if (s.pulling) line = 'Bringing your account\'s notes to this phone…';
  else if (s.running && waiting) line = `Copying… ${waiting} left`;
  else if (s.error && waiting) line = `${s.error} · ${waiting} waiting`;
  else if (waiting) line = `${waiting} waiting to be copied`;
  else if (s.stuck && s.stuck === s.foreign) line = 'Everything else is copied';
  else if (s.stuck) line = 'The rest is copied';
  else line = s.lastDone ? `Everything is copied · ${relativeDay(localDate(new Date(s.lastDone)), localDate())} ${timeOfDay(s.lastDone)}` : 'Everything is copied';
  return h('div', { class: 'card stack' },
    h('h2', { class: 'card__title' }, 'In step with your account'),
    h('p', { class: waiting || s.stuck ? 'small' : 'small account__ok' }, line),
    s.clashes
      ? h('div', { class: 'notice stack' },
        h('p', null, `${s.clashes === 1 ? 'One change was' : `${s.clashes} changes were`} made here and on another device at the same time. This phone's version was kept; the other one is in Activity.`),
        h('details', null, h('summary', { class: 'small' }, 'Which ones?'),
          h('ul', { class: 'muted small' }, clashes().map((c) => h('li', null,
            `${c.table} · ${c.field === '*' ? 'deleted there, edited here' : c.field} · ${String(c.id ?? '').slice(0, 8)} · ${c.at ? timeOfDay(c.at) : ''}`)))),
        h('button', { type: 'button', class: 'btn btn--small', data: { action: 'cloud-clashes-ok' } }, 'Got it'))
      : null,
    s.joined
      ? h('div', { class: 'notice stack' },
        h('p', null, `${s.joined === 1 ? 'One note was' : `${s.joined} notes were`} already in your account, so this phone now uses the account's copy.`),
        h('button', { type: 'button', class: 'btn btn--small', data: { action: 'cloud-joined-ok' } }, 'Got it'))
      : null,
    s.audioPending ? h('p', { class: 'muted small' }, `${s.audioPending} audio file${s.audioPending === 1 ? '' : 's'} still to upload.`) : null,
    s.foreign
      ? h('div', { class: 'notice stack' },
        h('p', null, s.foreignNotes
          ? `${s.foreignNotes === 1 ? 'One note' : `${s.foreignNotes} notes`} on this phone belong to another Mullo account, so they aren't in this one yet.`
          : 'Some notes here belong to another Mullo account.'),
        h('p', { class: 'small' }, 'They stay on this phone. Use them here too (the other account keeps its copy), or sign in to that account.'),
        s.running ? null : h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn btn--small', data: { action: 'cloud-use-here' } }, 'Use them in this account'),
          h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'cloud-other-account' } }, 'Sign in to the other account')))
      : null,
    s.stuck - s.foreign > 0
      ? h('div', { class: 'notice stack' },
        h('p', null, `${s.stuck - s.foreign} couldn't be copied yet. Mullo tries again each time it starts.`),
        h('p', { class: 'small' }, 'Why: ', s.stuckReasons.join('; ')),
        s.running ? null : h('button', { type: 'button', class: 'btn btn--small', data: { action: 'cloud-retry' } }, 'Try again'))
      : null,
    s.running ? null : h('button', { type: 'button', class: 'btn', data: { action: 'cloud-now' } }, 'Sync now'));
}

function deleteCard(user) {
  if (!signIn.confirmDelete) {
    return h('button', { type: 'button', class: 'btn btn--ghost btn--danger', data: { action: 'account-delete-ask' } }, 'Delete account');
  }
  const own = ctx.config?.ownServer ? hostOf(ctx.config.supabaseUrl) : null;
  const pro = !own && knownPlan(user.id)?.plan === 'pro';
  const store = knownPlan(user.id)?.store;
  return h('div', { class: 'card stack' },
    h('h2', { class: 'card__title' }, 'Delete your account?'),
    h('p', { class: 'small' }, own
      ? `Your account on ${own} and everything in it is deleted: notes, audio, tasks and history. This can't be undone.`
      : 'Deletes your Mullo account and everything in it: notes, audio, tasks and history. This can\'t be undone.'),
    pro && store === 'apple'
      ? h('p', { class: 'notice' }, 'This doesn\'t cancel your Apple subscription. Cancel it in your iPhone\'s Settings, your name, Subscriptions, or it keeps renewing.')
      : pro && store === 'google'
        ? h('p', { class: 'notice' }, 'This doesn\'t cancel your Google Play subscription. Cancel it in the Play Store, Payments & subscriptions, or it keeps renewing.')
        : pro && store !== 'given' ? h('p', { class: 'notice' }, 'Your subscription is cancelled now, with no refund for the rest of the month.') : null,
    h('p', { class: 'muted small' }, 'The notes on this phone stay here. Connected apps and API keys stop working.'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--danger', data: { action: 'account-delete' } }, 'Yes, delete my account'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'account-delete-cancel' } }, 'Cancel')));
}

const signInFor = (which) => (which === 'mullo' ? mulloIn : signIn);
const accountFor = (which) => (which === 'mullo' ? mulloAccount() : account());
const whichOf = (el) => (el.dataset.which === 'mullo' ? 'mullo' : 'notes');
const tagged = (which, data) => (which === 'mullo' ? { ...data, which } : data);

const legalNeeded = (which = 'notes') => Boolean(mulloServer()) && (which === 'mullo' || !ctx.config?.ownServer);
const legalAgreed = (which = 'notes') => !legalNeeded(which) || signInFor(which).agreed === true;
const LEGAL_FIRST = 'First tick that you\'ve read the Privacy Policy and agree to the Terms of Service.';

const legalLink = (page, title) => h('a', { href: `${mulloServer()}/${page}`, data: { action: 'open-legal', page } }, title);

function legalCard(which) {
  return h('div', { class: 'card stack' },
    h('p', { class: 'small' }, 'Please read these before you sign in.'),
    h('div', { class: 'legal-tick' },
      h('input', { type: 'checkbox', id: which === 'mullo' ? 'legal-mullo' : 'legal', checked: signInFor(which).agreed, data: tagged(which, { action: 'legal-tick' }) }),
      h('label', { for: which === 'mullo' ? 'legal-mullo' : 'legal' },
        'I have read the ', legalLink('privacy', 'Privacy Policy'), ' and agree to the ', legalLink('terms', 'Terms of Service'), '.')));
}

function signOutButton(which, question) {
  return signInFor(which).confirmOut
    ? h('div', { class: 'card stack' },
      h('p', { class: 'small' }, question),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--danger', data: tagged(which, { action: 'account-out' }) }, 'Yes, sign out'),
        h('button', { type: 'button', class: 'btn btn--ghost', data: tagged(which, { action: 'account-out-cancel' }) }, 'Cancel')))
    : h('button', { type: 'button', class: 'btn btn--ghost', data: tagged(which, { action: 'account-out-ask' }) }, 'Sign out');
}

function mulloAccountRow() {
  if (!twoAccounts()) return null;
  const u = mulloAccount().user();
  return group('Mullo account, for the AI',
    linkRow('#/settings/mullo-account', '🤖', u ? 'Signed in to Mullo' : 'Sign in to Mullo',
      u ? (u.email ?? '-') : 'Transcripts, summaries, tasks and Ask go through Mullo\'s server, which needs it'));
}

export async function accountPage() {
  const user = account().user();
  if (!account().on) {
    return subpage('Account', h('p', { class: 'muted small' }, 'This copy of Mullo has no account server set. Your notes are saved on this device.'));
  }
  if (user) {
    return subpage('Account',
      photoCard(user),
      h('div', { class: 'card stack' },
        h('span', { class: 'field__label' }, 'Signed in as'),
        userText('p', user.email ?? '-', { class: 'account__email' })),
      await copyCard(),
      mulloAccountRow(),
      signOutButton('notes', 'Sign out? Everything stays on this device.'),
      deleteCard(user));
  }
  return subpage('Sign in', ...signInSteps('notes'), mulloAccountRow());
}

export function mulloAccountPage() {
  if (!twoAccounts()) return accountPage();
  const user = mulloAccount().user();
  const about = h('p', { class: 'muted small' }, 'Your notes stay on your own server, ', userText('strong', hostOf(ctx.config.supabaseUrl)),
    '. This Mullo account is only for the AI: transcripts, summaries, tasks and Ask go through Mullo\'s server, with your plan or your own AI key.');
  if (user) {
    return subpage('Mullo account',
      h('div', { class: 'card stack' },
        h('span', { class: 'field__label' }, 'Signed in to Mullo as'),
        userText('p', user.email ?? '-', { class: 'account__email' })),
      about,
      signOutButton('mullo', 'Sign out of Mullo? The AI pauses until you sign in again. Your notes stay.'),
      h('p', { class: 'muted small' }, 'To delete this Mullo account: Settings, Developers, Your own server, Back to Mullo\'s server, then Account.'));
  }
  return subpage('Sign in to Mullo', about, ...signInSteps('mullo'));
}

const webProviders = { notes: undefined, mullo: undefined };
function webProvidersFor(which) {
  if (webProviders[which] === undefined) {
    webProviders[which] = null;
    accountFor(which).providers().then((p) => { webProviders[which] = p; ctx.refresh({ force: true }); });
  }
  return webProviders[which];
}

function appleLogo() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 17 20');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'btn--apple__logo');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('d', 'M14.2 10.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9 0 0-2.7-1-2.7-4.1zM11.6 3c.7-.9 1.2-2 1.1-3.2-1 0-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.1 1.1.1 2.3-.6 3-1.5z');
  svg.append(path);
  return svg;
}

function signInSteps(which) {
  const s = signInFor(which);
  if (s.step === 'code') {
    return [
      h('form', { class: 'card stack', data: tagged(which, { action: 'account-verify' }) },
        h('p', null, 'We emailed a sign-in code to ', userText('strong', s.email), '. It works for one hour.'),
        h('label', { class: 'field' },
          h('span', { class: 'field__label' }, 'Code'),
          h('input', {
            name: 'code', class: 'account__code', inputmode: 'numeric', autocomplete: 'one-time-code',
            maxlength: '64', placeholder: '123456', autofocus: true, 'aria-label': 'The code from the email',
          })),
        h('button', { type: 'submit', class: 'btn btn--primary' }, 'Sign in')),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--ghost', data: tagged(which, { action: 'account-resend' }) }, 'Send a new code'),
        h('button', { type: 'button', class: 'btn btn--ghost', data: tagged(which, { action: 'account-other' }) }, 'Use a different email')),
      h('p', { class: 'muted small' }, 'No email? Look in Spam. A new code makes the old one stop working.'),
    ];
  }
  const locked = !legalAgreed(which);
  const ownNotes = which === 'notes' && ctx.config?.ownServer;
  const web = ownNotes || inPhoneApp() ? null : webProvidersFor(which);
  const googleButton = (action) => h('button', { type: 'button', class: 'btn btn--primary btn--google', disabled: locked, data: tagged(which, { action, provider: 'google', gate: 'legal' }) },
    h('span', { class: 'btn--google__g', 'aria-hidden': 'true' }, 'G'), 'Continue with Google');
  const appleButton = (action) => h('button', { type: 'button', class: 'btn btn--apple', disabled: locked, data: tagged(which, { action, provider: 'apple', gate: 'legal' }) },
    appleLogo(), 'Continue with Apple');
  const providerButtons = [
    appleSignInAvailable() && !ownNotes ? appleButton('account-apple') : null,
    googleSignInAvailable() && !ownNotes ? googleButton('account-google') : null,
    web?.google ? googleButton('account-web') : null,
    web?.apple ? appleButton('account-web') : null,
  ].filter(Boolean);
  return [
    legalNeeded(which) ? legalCard(which) : null,
    providerButtons.length ? [...providerButtons, h('p', { class: 'muted small account__or' }, 'or with your email')] : null,
    ownNotes
      ? h('p', { class: 'notice' }, 'You\'re signing in to your own server, ', userText('strong', hostOf(ctx.config.supabaseUrl)),
        ', not your Mullo account. Back to Mullo: Settings, Developers, Your own server.')
      : null,
    h('form', { class: 'card stack', data: tagged(which, { action: 'account-send' }) },
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, 'Your email'),
        h('input', { name: 'email', type: 'email', autocomplete: 'email', value: s.email, placeholder: 'you@example.com', autofocus: true })),
      h('button', { type: 'submit', class: 'btn btn--primary', disabled: locked, data: { gate: 'legal' } }, 'Email me a code')),
    h('p', { class: 'muted small' }, 'No password: we email you a code. New here? The same code makes your account.'),
    h('p', { class: 'muted small' }, 'Signing in doesn\'t change the notes on this device.'),
  ];
}

async function providerSheet(el, provider, idToken) {
  const which = whichOf(el);
  if (!legalAgreed(which)) { ctx.toast(LEGAL_FIRST, { error: true }); return; }
  el.disabled = true;
  try {
    const nonce = await signInNonce();
    const token = await idToken(nonce.hashed);
    noteTicked(legalNeeded(which));
    const user = await accountFor(which).signInWithIdToken(provider, token, nonce.raw);
    signInFor(which).agreed = false;
    ctx.toast(which === 'mullo' ? `Signed in to Mullo as ${user.email}` : `Signed in as ${user.email}`);
  } catch (err) {
    noteTicked(false);
    if (!err.cancelled) ctx.toast(err.message, { error: true });
  } finally { el.disabled = false; }
}

export const actions = {
  'legal-tick'(el) {
    const which = whichOf(el);
    signInFor(which).agreed = el.checked;
    for (const button of document.querySelectorAll('[data-gate="legal"]')) button.disabled = !legalAgreed(which);
  },
  'account-send'(form) {
    const which = whichOf(form);
    if (!legalAgreed(which)) { ctx.toast(LEGAL_FIRST, { error: true }); return undefined; }
    return busy(form, async () => {
      const s = signInFor(which);
      s.email = await accountFor(which).sendCode(form.elements.email.value);
      s.step = 'code';
      ctx.toast('Code sent - check your email');
      ctx.refresh({ force: true });
    });
  },
  'account-verify'(form) {
    const which = whichOf(form);
    return busy(form, async () => {
      const s = signInFor(which);
      noteTicked(legalNeeded(which) && legalAgreed(which));
      let user;
      try { user = await accountFor(which).verifyCode(s.email, form.elements.code.value); } catch (err) { noteTicked(false); throw err; }
      s.step = 'email';
      s.agreed = false;
      ctx.toast(which === 'mullo' ? `Signed in to Mullo as ${user.email}` : `Signed in as ${user.email}`);
    });
  },
  'account-google'(el) { return providerSheet(el, 'google', googleIdToken); },
  'account-apple'(el) { return providerSheet(el, 'apple', appleIdToken); },
  async 'account-web'(el) {
    const which = whichOf(el);
    if (!legalAgreed(which)) { ctx.toast(LEGAL_FIRST, { error: true }); return; }
    el.disabled = true;
    try {
      const to = await accountFor(which).redirectUrl(el.dataset.provider, location.origin + location.pathname,
        { which, ticked: legalNeeded(which), back: location.hash || '#/settings/account' });
      location.assign(to);
    } catch (err) {
      ctx.toast(err.message, { error: true });
      el.disabled = false;
    }
  },
  async 'account-resend'(el) {
    const which = whichOf(el);
    el.disabled = true;
    try {
      await accountFor(which).sendCode(signInFor(which).email);
      ctx.toast('New code sent');
    } catch (err) { ctx.toast(err.message, { error: true }); } finally { el.disabled = false; }
  },
  async 'cloud-link'(el) {
    el.disabled = true;
    try {
      await linkDevice();
      ctx.toast('Syncing with your account');
    } catch (err) { ctx.toast(err.message, { error: true }); el.disabled = false; }
    ctx.refresh({ force: true });
  },
  async 'cloud-use-here'(el) {
    el.disabled = true;
    try {
      await useForeignHere();
      ctx.toast('Copying them into this account');
    } catch (err) { ctx.toast(err.message, { error: true }); el.disabled = false; }
    ctx.refresh({ force: true });
  },
  async 'cloud-other-account'() {
    await pushBeforeSignOut(account());
    await account().signOut();
    location.hash = '#/settings/account';
    ctx.refresh({ force: true });
  },
  async 'cloud-switch'(el) {
    el.disabled = true;
    try {
      await switchToThisAccount();
      ctx.toast('Syncing with this account');
    } catch (err) { ctx.toast(err.message, { error: true }); el.disabled = false; }
    ctx.refresh({ force: true });
  },
  async 'cloud-retry'(el) {
    el.disabled = true;
    const s = await retryNow();
    ctx.toast(s.stuck ? `${s.stuck} still couldn't be copied` : 'All copied');
    ctx.refresh({ force: true });
  },
  async 'cloud-now'(el) {
    el.disabled = true;
    await syncNow({ pull: true });
    ctx.refresh({ force: true });
  },
  'cloud-clashes-ok'() { clearClashes(); ctx.refresh({ force: true }); },
  'cloud-joined-ok'() { clearJoined(); ctx.refresh({ force: true }); },
  'account-other'(el) { signInFor(whichOf(el)).step = 'email'; ctx.refresh({ force: true }); },
  'account-out-ask'(el) { signInFor(whichOf(el)).confirmOut = true; ctx.refresh({ force: true }); },
  'account-out-cancel'(el) { signInFor(whichOf(el)).confirmOut = false; ctx.refresh({ force: true }); },
  async 'account-out'(el) {
    const which = whichOf(el);
    signInFor(which).confirmOut = false;
    if (which !== 'mullo' && account().isReviewAccount()) {
      try {
        const { reset } = await resetBeforeSignOut(ctx.config?.ownServer ? null : mulloServer());
        if (reset) ctx.toast('Review account reset to its demo notes');
      } catch (err) { ctx.toast(`Not reset: ${err.message}`, { error: true }); }
    }
    await pushBeforeSignOut(accountFor(which));
    await accountFor(which).signOut();
    ctx.toast(which === 'mullo' ? 'Signed out of Mullo - the AI waits until you sign in again' : 'Signed out - your notes are still on this device');
  },
  'account-delete-ask'() { signIn.confirmDelete = true; signIn.confirmOut = false; ctx.refresh({ force: true }); },
  'account-delete-cancel'() { signIn.confirmDelete = false; ctx.refresh({ force: true }); },
  async 'account-delete'(el) {
    el.disabled = true;
    el.textContent = 'Deleting…';
    try {
      const server = ctx.config?.ownServer ? null : mulloServer();
      const appleCode = server && appleCodeAvailable() && account().signInMethods().includes('apple')
        ? await appleAuthCode() : null;
      await account().deleteAccount(server, { appleCode });
      forgetAccountCopy();
      signIn.confirmDelete = false;
      signIn.step = 'email';
      ctx.toast('Your account is deleted. The notes on this phone are still here.');
      location.hash = '#/settings';
      ctx.refresh({ force: true });
    } catch (err) {
      ctx.toast(err.cancelled ? 'Not deleted. Confirm with Apple to delete your account.' : err.message, { error: true });
      el.disabled = false;
      el.textContent = 'Yes, delete my account';
    }
  },
  async 'photo-pick'(input) {
    const file = input.files?.[0];
    input.value = '';
    const user = account().user();
    if (!file || !user) return;
    try {
      savePhoto(user.id, await shrinkPhoto(file));
      ctx.toast('Photo saved');
    } catch (err) { ctx.toast(err.message, { error: true }); }
    ctx.refresh({ force: true });
  },
  'photo-remove'() {
    removePhoto(account().user()?.id);
    ctx.refresh({ force: true });
  },
  async 'store-buy'(el) {
    const plan = el.dataset.plan === 'max' ? 'max' : 'pro';
    const later = plan === 'pro' && currentPlan()?.tier === 'max';
    const end = currentPlan()?.periodEnd;
    el.disabled = true;
    try {
      const done = await buyPlan(plan);
      if (done === 'bought') {
        ctx.toast(later ? (end ? `${PLAN_NAME.max} until ${planDate(end)}, then ${PLAN_NAME[plan]}.` : `${PLAN_NAME[plan]} starts at your next renewal.`)
            : `${PLAN_NAME[plan]} is on. Thank you!`);
      } else if (done === 'pending') ctx.toast(`Waiting for the payment. ${PLAN_NAME[plan]} turns on once it goes through.`);
      askAgain('me');
    } catch (err) { ctx.toast(err.message, { error: true }); } finally { el.disabled = false; ctx.refresh({ force: true }); }
  },
  async 'store-restore'(el) {
    el.disabled = true;
    try {
      const n = await restorePlan();
      ctx.toast(n ? 'Your plan is restored' : `No active Mullo subscription on this ${storeKind() === 'apple' ? 'Apple ID' : 'Google account'}`);
      askAgain('me');
    } catch (err) { ctx.toast(err.message, { error: true }); } finally { el.disabled = false; ctx.refresh({ force: true }); }
  },
  'store-manage'() {
    storeManage();
    for (const s of [15, 45, 90]) setTimeout(() => { askAgain('me'); ctx.refresh(); }, s * 1000);
  },
  'compare-plans'() { comparePlansOpen = !comparePlansOpen; ctx.refresh({ force: true }); },
  async 'sub-claim'() {
    if (subClaiming) return;
    subClaiming = true;
    subClaimProblem = null;
    ctx.refresh({ force: true });
    try {
      const report = await claimTrial(ctx.config.bridgeUrl);
      const p = currentPlan();
      if (p?.plan === 'trial') ctx.toast(claimedWords(p));
      else if (report?.trialHeld) ctx.toast(HELD_WORDS);
      askAgain('me');
    } catch (err) { subClaimProblem = err.message; } finally { subClaiming = false; ctx.refresh({ force: true }); }
  },
  'play-manage'() { const server = mulloServer(); if (server) openOutside(`${server}/go/google-play`); },
  async 'sub-checkout'(el) {
    el.disabled = true;
    try {
      const { url } = await mulloAccount().server(ctx.config.bridgeUrl, '/api/billing/checkout', { plan: el.dataset.plan === 'max' ? 'max' : 'pro' });
      openOutside(url);
    } catch (err) {
      ctx.toast(err.message, { error: true });
    } finally { el.disabled = false; }
  },
  async 'sub-portal'(el) {
    el.disabled = true;
    try {
      const { url } = await billingPortal();
      openOutside(url);
    } catch (err) {
      ctx.toast(err.message, { error: true });
    } finally { el.disabled = false; }
  },
  'open-legal'(el) {
    const server = mulloServer();
    if (server && ['privacy', 'terms', 'accessibility', 'service-providers'].includes(el.dataset.page)) openOutside(`${server}/${el.dataset.page}?from=app`);
  },
};
