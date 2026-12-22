import { h, userText } from '../dom.js';
import { ctx } from '../context.js';
import { aiAccount } from '../../domain/pipeline.js';
import { inAndroidApp } from '../../core/native.js';
import { mulloAccount } from '../../core/account.js';
import { mulloServerOf } from '../../core/connected-apps.js';
import { knownPlan, rememberPlan } from '../../core/ai-plan.js';
import { status as cloudStatus } from '../../core/cloud-sync.js';
import { parseRoute, previousHash } from '../router.js';
import { registerActions } from '../../events.js';

export const live = new Map();
export function answer(key, load) {
  let e = live.get(key);
  if (!e) { e = { value: undefined, error: null, done: false, asked: false, ask: 0 }; live.set(key, e); }
  if (!e.asked) {
    e.asked = true;
    const ask = ++e.ask;
    Promise.resolve().then(load)
      .then((value) => { if (ask === e.ask) { e.value = value; e.error = null; } },
        (err) => { if (ask === e.ask) e.error = err; })
      .finally(() => { if (ask === e.ask) { e.done = true; ctx.refresh(); } });
  }
  return e;
}

export function askAgain(...keys) {
  for (const key of keys.length ? keys : live.keys()) {
    const e = live.get(key);
    if (e) e.asked = false;
  }
}

export function group(title, ...rows) {
  const items = rows.flat().filter(Boolean);
  if (!items.length) return null;
  return h('section', { class: 'set-group' },
    title ? h('h2', { class: 'set-group__title' }, title) : null,
    h('div', { class: 'set-list' }, items));
}

export function rowInner(icon, title, subtitle) {
  return [
    h('span', { class: 'set-row__icon', 'aria-hidden': 'true' }, icon),
    h('span', { class: 'set-row__text' },
      h('span', { class: 'set-row__title' }, title),
      subtitle ? userText('span', subtitle, { class: 'set-row__sub' }) : null),
  ];
}

export const linkRow = (href, icon, title, subtitle) =>
  h('a', { class: 'set-row', href }, rowInner(icon, title, subtitle), h('span', { class: 'set-row__chev', 'aria-hidden': 'true' }, '›'));

export const switchRow = (field, icon, title, subtitle, on, { disabled = false } = {}) =>
  h('label', { class: 'set-row' }, rowInner(icon, title, subtitle),
    h('input', {
      type: 'checkbox', role: 'switch', class: 'switch', checked: on, 'aria-label': title, disabled,
      data: { action: 'settings-toggle', field },
    }));

const PARENT = { developers: 'connections', ai: 'connections', google: 'connections', 'google-calendar': 'connections', 'google-tasks': 'connections', 'claude-requests': 'connections', 'memory-import': 'memory', 'memory-build': 'memory', 'memory-history': 'memory' };
const PARENT_TITLE = { connections: 'Connections', memory: 'Memory' };
const parentOf = (section) => PARENT[section] ?? (adminKit ? adminKit.parentOf(section) : undefined);

export function subpage(title, ...body) {
  const parent = parentOf(parseRoute(location.hash).params.section);
  const back = parent && previousHash() === `#/settings/${parent}`
    ? { href: `#/settings/${parent}`, label: PARENT_TITLE[parent] ?? adminKit?.parentTitle(parent) }
    : { href: '#/settings', label: 'Settings' };
  return h('div', { class: 'set-page' },
    h('a', { class: 'back', href: back.href, data: { action: 'settings-back' } }, `‹ ${back.label}`),
    h('h1', { class: 'page-head__title' }, title),
    body);
}

export function choiceList(field, choices, current, action = 'settings-pick') {
  return h('div', { class: 'set-list' }, choices.map(([value, label, sub]) =>
    h('button', {
      type: 'button', class: ['set-row', 'set-choice', value === current && 'is-selected'],
      'aria-pressed': String(value === current), data: { action, field, value },
    },
    h('span', { class: 'set-row__text' }, h('span', { class: 'set-row__title' }, label), sub ? h('span', { class: 'set-row__sub' }, sub) : null),
    h('span', { class: 'set-choice__mark', 'aria-hidden': 'true' }, value === current ? '✓' : ''))));
}

export function hubCopyLine() {
  const s = cloudStatus();
  if (s.state !== 'mine') return 'Signed in · tap to copy your notes into your account';
  const waiting = s.pending + s.audioPending;
  return waiting ? `Signed in · ${waiting} waiting to be copied` : 'Signed in';
}
export function openOutside(url) {
  if (inAndroidApp()) { location.href = url; return; }
  const tab = window.open(url, '_blank');
  if (tab) tab.opener = null;
  else location.assign(url);
}

export async function loadMe() {
  const me = await aiAccount();
  const user = mulloAccount().user();
  if (user && me) rememberPlan(user.id, me);
  return me;
}
export async function busy(form, work) {
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  try { await work(); } catch (err) { ctx.toast(err.message, { error: true }); } finally { if (button) button.disabled = false; }
}
export const isAdminHere = () => Boolean(knownPlan(mulloAccount().user()?.id)?.admin);
export let adminKit = null;
export async function loadAdmin() {
  if (adminKit === null && isAdminHere()) {
    adminKit = await import('../../admin/settings.js').then((m) => { registerActions(m.actions); return m; }, () => false);
  }
  return isAdminHere() ? adminKit || null : null;
}
export const mulloServer = () => mulloServerOf(ctx.config);

