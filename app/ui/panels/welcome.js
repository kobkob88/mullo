import { h } from '../dom.js';
import { ctx } from '../context.js';
import { mascot } from '../mascot.js';
import { mark, take } from '../motion.js';
import { openLayer, closeLayer, onNextBack } from '../back-layer.js';
import { mulloAccount } from '../../core/account.js';
import { knownPlan } from '../../core/ai-plan.js';
import { listRecordings } from '../../domain/recordings.js';
import { markWatchStep, watchSetup } from '../../domain/funnel.js';
import { claimCardState, claimTrial, giftWords, claimedWords, ownKeyPays, HELD_WORDS } from '../../domain/trial-offer.js';
import { welcomeSteps, isDone, markDone, clearDone, leaveBy, previewClaimed } from '../../domain/onboarding.js';
import { previousHash } from '../router.js';
import { watchState, watchSteps } from './library.js';

export const screen = 'welcome';

let at = 'welcome';
let shown = null;
const backs = [];
let claiming = false;
let claimProblem = null;
let claimed = null;
let preview = null;

const userId = () => mulloAccount()?.user?.()?.id ?? null;

let leaving = false;
export const wanted = () => Boolean(userId()) && (leaving || Boolean(preview) || !isDone(userId()));

export function replay(offer) {
  left();
  clearDone(userId());
  preview = offer;
}

export function left() {
  markDone(userId());
  leaving = false;
  at = 'welcome';
  shown = null;
  backs.length = 0;
  claiming = false;
  claimProblem = null;
  claimed = null;
  preview = null;
  take('welcome-step');
  take('gift-claimed');
}

function offerNow() {
  if (preview) return preview;
  const id = userId();
  return claimCardState({ signedIn: Boolean(id), plan: id ? knownPlan(id) : null, ownKey: ownKeyPays(ctx.config) });
}

const stepsNow = () => welcomeSteps({ offer: offerNow().show || Boolean(claimed) });

export async function render() {
  const steps = stepsNow();
  if (!steps.includes(at)) at = 'note';
  const fresh = shown !== at;
  shown = at;
  const entering = take('welcome-step');
  const i = steps.indexOf(at);
  const heading = (text) => h('h1', { class: 'welcome__title focus-target', tabindex: '-1', autofocus: fresh }, text);
  const body = {
    welcome: () => stepWelcome(heading),
    watch: async () => stepWatch(heading, await listRecordings()),
    gift: () => stepGift(heading),
    note: () => stepNote(heading),
  }[at];
  return h('div', { class: ['welcome', 'stack', entering && 'view-fade'] },
    h('p', { class: 'muted small welcome__count' }, `Step ${i + 1} of ${steps.length}`),
    await body(),
    i > 0 ? h('button', { type: 'button', class: 'btn btn--ghost welcome__back', data: { action: 'welcome-back' } }, 'Back') : null);
}

function stepWelcome(heading) {
  return [
    h('div', { class: 'mullo-stage' }, mascot('idle', { size: 'card' })),
    heading('Capture the thought before it goes away. From your wrist.'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'welcome-next' } }, 'Start'),
      notNow()),
  ];
}

function notNow() {
  return h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'welcome-skip' } }, 'Not now');
}

function stepWatch(heading, recordings) {
  const state = watchState(recordings);
  const none = watchSetup(userId()).none;
  return [
    heading('Set up your watch'),
    h('div', { data: { say: `Watch setup: ${state.doneCount} of 3 steps done` } }, watchSteps(state)),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'welcome-next' } }, 'Next'),
      none ? null : h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'welcome-no-watch' } }, 'No watch')),
  ];
}

function withNumber(text, minutes, glide) {
  const num = Number(minutes).toLocaleString('en-US');
  const i = text.indexOf(num);
  if (i < 0) return text;
  return [text.slice(0, i), h('span', { class: 'welcome__n', data: { flip: glide ? 'gift-n' : null } }, num), text.slice(i + num.length)];
}

function stepGift(heading) {
  if (claimed) {
    const p = preview ? null : knownPlan(userId());
    const plan = p?.plan === 'trial' ? p : claimed;
    return [
      h('div', { class: 'mullo-stage' }, mascot('ready', { size: 'card' })),
      heading(withNumber(claimedWords(plan), plan.minutesAllowed, take('gift-claimed'))),
      h('p', { class: 'muted small', data: { say: 'Claimed' } }, 'Claimed'),
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'welcome-next' } }, 'Next'),
    ];
  }
  const offer = offerNow();
  return [
    h('div', { class: 'mullo-stage' }, mascot('idle', { size: 'card' })),
    heading(withNumber(giftWords(offer), offer.minutes, true)),
    h('div', { class: 'row', data: { say: claiming ? 'Claiming' : claimProblem } },
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'welcome-claim' }, disabled: claiming }, claiming ? 'Claiming…' : 'Claim them'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'welcome-next' } }, claimProblem ? 'Next' : 'Later')),
    claimProblem ? h('p', { class: 'notice notice--alert', role: 'alert' }, claimProblem) : null,
    preview ? h('p', { class: 'muted small' }, 'Preview from Admin: Claim shows the moment, nothing is claimed.') : null,
  ];
}

function stepNote(heading) {
  return [
    heading('Record your first note.'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'welcome-record' } }, 'Record'),
      notNow()),
    watchSetup(userId()).shortcut ? h('p', { class: 'muted' }, 'or double-press on your watch') : null,
  ];
}

function next() {
  const steps = stepsNow();
  const from = at;
  const to = steps[steps.indexOf(from) + 1];
  if (!to) { leaveTo('#/library'); return; }
  const back = () => {
    backs.splice(backs.lastIndexOf(back), 1);
    at = from;
    mark('welcome-step');
    ctx.refresh({ force: true });
  };
  backs.push(back);
  openLayer(back);
  at = to;
  mark('welcome-step');
  ctx.refresh({ force: true });
}

function leaveTo(to) {
  if (leaving) return;
  markDone(userId());
  leaving = true;
  const how = leaveBy({ to, below: previousHash() });
  const finish = () => { if (how === 'back') history.back(); else location.replace(to); };
  const open = backs.splice(0);
  if (!open.length) { finish(); return; }
  onNextBack(finish);
  for (const back of open.reverse()) closeLayer(back);
}

export const actions = {
  'welcome-next'() { next(); },
  'welcome-back'() {
    const back = backs.at(-1);
    if (!back) return;
    back();
    closeLayer(back);
  },
  'welcome-no-watch'() { markWatchStep('none'); next(); },
  async 'welcome-claim'() {
    if (claiming) return;
    if (preview) {
      claimed = previewClaimed(preview, Math.floor(Date.now() / 1000));
      mark('gift-claimed');
      ctx.refresh({ force: true });
      return;
    }
    claiming = true;
    claimProblem = null;
    ctx.refresh({ force: true });
    try {
      const report = await claimTrial(ctx.config.bridgeUrl);
      if (report?.trialHeld) ctx.toast(HELD_WORDS);
      else {
        claimed = report;
        mark('gift-claimed');
      }
    } catch (err) { claimProblem = err.message; } finally { claiming = false; ctx.refresh({ force: true }); }
  },
  'welcome-record'() { leaveTo('#/record'); },
  'welcome-skip'() { leaveTo('#/library'); },
};
