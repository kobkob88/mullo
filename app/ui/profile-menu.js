import { h, userText } from './dom.js';
import { calm } from './motion.js';
import { applyTheme } from './theme.js';
import { parseRoute, previousHash } from './router.js';
import { openLayer, closeLayer, layerGo, stepBack } from './back-layer.js';
import { framedHash } from './settings/frame.js';
import { currentPlan, planBadge, actions as accountActions } from './settings/account.js';
import { hubCopyLine } from './settings/kit.js';
import { getSettings, updateSettings } from '../core/settings.js';
import { account } from '../core/account.js';
import { getSession } from '../core/auth.js';
import { photoFor } from '../core/profile-photo.js';
import { monthUsage } from '../core/usage.js';
import { listRecordings } from '../domain/recordings.js';
import { unreadCount, dotShows, markDotSeen, markRead } from '../core/whats-new.js';

const SPRING = 'cubic-bezier(0.34, 1.4, 0.5, 1)';
const OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const GLIDE = 'cubic-bezier(0.16, 1, 0.3, 1)';
const LOOKS = [['light', 'Light'], ['dark', 'Dark'], ['system', 'Auto']];

let layer = null;
let confirmOut = false;
let growFrom = null;
let returnTo = null;
let routeSeen = null;

const avatarEl = () => document.getElementById('head-avatar');
const isSettings = (hash) => framedHash(hash);

export function drawDot() {
  const btn = avatarEl();
  if (!btn) return;
  let dot = btn.querySelector('.head-avatar__dot');
  if (!dotShows()) { dot?.remove(); return; }
  if (!dot) {
    dot = h('span', { class: 'head-avatar__dot', 'aria-hidden': 'true' });
    btn.append(dot);
  }
  btn.setAttribute('aria-label', 'Account and settings, something new');
}

function popDot() {
  const btn = avatarEl();
  const dot = btn?.querySelector('.head-avatar__dot');
  markDotSeen();
  btn?.setAttribute('aria-label', 'Account and settings');
  if (!dot) return;
  if (calm()) { dot.remove(); return; }
  dot.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(0)', opacity: 0 }], { duration: 220, easing: 'ease-in', fill: 'forwards' })
    .finished.then(() => dot.remove(), () => dot.remove());
}

const darkNow = () => {
  const theme = document.documentElement.dataset.theme;
  if (theme) return theme === 'dark';
  return Boolean(globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches);
};
const darkFor = (appearance) => (appearance === 'system' ? Boolean(globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches) : appearance === 'dark');

export function switchTheme(appearance, from) {
  const flip = () => applyTheme(appearance);
  if (darkFor(appearance) === darkNow() || calm() || typeof document.startViewTransition !== 'function' || !from?.isConnected) { flip(); return; }
  const r = from.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  try {
    const t = document.startViewTransition(flip);
    t.ready.then(() => document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: 560, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', pseudoElement: '::view-transition-new(root)' },
    )).catch(() => {});
  } catch { flip(); }
}

function lookPicker() {
  const current = getSettings().appearance ?? 'system';
  const at = Math.max(0, LOOKS.findIndex(([v]) => v === current));
  return h('div', { class: 'pmenu__look', role: 'radiogroup', 'aria-label': 'Appearance' },
    h('span', { class: `pmenu__pill pmenu__pill--${at}`, 'aria-hidden': 'true' }),
    LOOKS.map(([value, label]) => h('button', {
      type: 'button', role: 'radio', class: 'pmenu__look-btn', 'aria-checked': String(value === current),
      data: { action: 'profile-look', look: value },
    }, label)));
}

function face(user, name) {
  const photo = user ? photoFor(user.id) : null;
  return photo
    ? h('img', { class: 'pmenu__photo', src: photo, alt: '' })
    : h('span', { class: 'pmenu__photo', 'aria-hidden': 'true' }, String(name || '?').slice(0, 1).toUpperCase());
}

const item = (icon, label, data, extra = null) => h('button', { type: 'button', class: 'pmenu__item', data },
  h('span', { class: 'pmenu__icon', 'aria-hidden': 'true' }, icon),
  h('span', { class: 'pmenu__label' }, label),
  extra);
const chev = () => h('span', { class: 'pmenu__chev', 'aria-hidden': 'true' }, '›');

async function menuParts() {
  const user = account().user();
  const signedIn = Boolean(user);
  const name = signedIn ? (getSession()?.displayName ?? user.email ?? '') : account().on ? 'Sign in' : 'You';
  const sub = signedIn ? hubCopyLine() : account().on ? 'Keep your notes in your Mullo account' : 'Saved on this device';
  const badge = planBadge(currentPlan());
  const usage = monthUsage(await listRecordings().catch(() => []));
  const unread = unreadCount();
  return [
    h('button', { type: 'button', class: 'pmenu__me', data: { action: 'profile-go', go: signedIn || !account().on ? '#/settings' : '#/settings/account' } },
      face(user, signedIn ? user.email : name),
      h('span', { class: 'pmenu__who' },
        h('span', { class: 'pmenu__name-row' },
          userText('span', name, { class: 'pmenu__name' }),
          badge ? h('span', { class: `plan-badge plan-badge--${badge.toLowerCase()}` }, badge.toUpperCase()) : null),
        h('span', { class: 'pmenu__sub' }, sub))),
    h('div', { class: 'pmenu__tiles' },
      h('div', { class: 'pmenu__tile' }, h('span', { class: 'pmenu__tile-label' }, 'Recorded'), h('span', { class: 'pmenu__tile-value' }, `${Math.round(usage.minutes)} min`)),
      h('div', { class: 'pmenu__tile' }, h('span', { class: 'pmenu__tile-label' }, 'Questions asked'), h('span', { class: 'pmenu__tile-value' }, String(usage.questions)))),
    lookPicker(),
    h('hr', { class: 'pmenu__sep' }),
    item('⚙️', 'Settings', { action: 'profile-go', go: '#/settings' }, chev()),
    item('🔌', 'Connections', { action: 'profile-go', go: '#/settings/connections' }, chev()),
    item('✨', "What's new", { action: 'profile-whatsnew' },
      unread ? h('span', { class: 'pmenu__count', 'aria-label': `${unread} new` }, String(unread)) : null),
    item('🐞', 'Report a problem', { action: 'profile-go', go: '#/settings/report' }),
    signedIn ? h('hr', { class: 'pmenu__sep' }) : null,
    signedIn ? signOutPart() : null,
  ].filter(Boolean);
}

function signOutPart() {
  if (!confirmOut) return item('↩️', 'Sign out', { action: 'profile-out-ask' });
  return h('div', { class: 'pmenu__confirm' },
    h('p', { class: 'pmenu__ask' }, 'Sign out? Everything stays on this device.'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--small btn--danger', data: { action: 'profile-out' } }, 'Yes, sign out'),
      h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'profile-out-cancel' } }, 'Cancel')));
}

export const menuOpen = () => Boolean(layer);

async function openMenu() {
  if (layer) return;
  confirmOut = false;
  const menu = h('div', { class: 'pmenu', id: 'profile-menu', role: 'dialog', 'aria-label': 'Account' });
  layer = h('div', { class: 'pmenu-layer' },
    h('button', { type: 'button', class: 'pmenu-backdrop', tabindex: '-1', 'aria-hidden': 'true', data: { action: 'profile-menu-close' } }),
    menu);
  const mine = layer;
  const parts = await menuParts();
  if (layer !== mine) return;
  menu.append(...parts);
  document.body.append(layer);
  openLayer(shutMenu);
  const btn = avatarEl();
  btn?.setAttribute('aria-expanded', 'true');
  btn?.classList.add('is-open');
  popDot();
  if (!calm()) {
    menu.animate([{ opacity: 0, transform: 'scale(0.6) translateY(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: SPRING });
    [...menu.children].forEach((c, i) => c.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
      { duration: 300, delay: 40 + i * 26, easing: OUT, fill: 'backwards' }));
  }
  menu.querySelector('.pmenu__me')?.focus({ preventScroll: true });
}

export function closeMenu({ instant = false, focusBack = false } = {}) {
  if (!layer) return;
  const gone = layer;
  layer = null;
  confirmOut = false;
  const btn = avatarEl();
  btn?.setAttribute('aria-expanded', 'false');
  btn?.classList.remove('is-open');
  if (focusBack) btn?.focus({ preventScroll: true });
  const menu = gone.querySelector('.pmenu');
  if (instant || calm() || !menu) { gone.remove(); return; }
  gone.classList.add('is-leaving');
  menu.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.9) translateY(-4px)' }], { duration: 150, easing: 'ease-in', fill: 'forwards' })
    .finished.then(() => gone.remove(), () => gone.remove());
}

function shutMenu() { closeMenu(); }
function dismiss(how) { closeMenu(how); closeLayer(shutMenu); }

async function redrawMenu() {
  const menu = layer?.querySelector('.pmenu');
  if (!menu) return;
  const mine = layer;
  const parts = await menuParts();
  if (layer !== mine) return;
  menu.replaceChildren(...parts);
}

const card = () => {
  const view = document.getElementById('view');
  const v = view?.getBoundingClientRect();
  if (!v) return null;
  const top = Math.max(v.top, document.querySelector('.shell-head')?.getBoundingClientRect().bottom ?? 0);
  const bottom = Math.min(v.bottom, innerHeight);
  return { left: v.left, top, width: v.width, height: Math.max(1, bottom - top) };
};
const boxAt = (b) => `translate(${b.left}px, ${b.top}px) scale(${b.width / innerWidth}, ${b.height / innerHeight})`;

function grow(root, from) {
  for (const el of [root, ...root.querySelectorAll('.view-push, .view-pop, .view-fade')]) el.classList.remove('view-push', 'view-pop', 'view-fade');
  const to = card();
  if (!to) return;
  const shade = h('div', { class: 'grow-layer', 'aria-hidden': 'true' });
  document.body.append(shade);
  root.classList.add('is-growing');
  shade.animate([
    { transform: boxAt(from), opacity: 1 },
    { offset: 0.7, transform: boxAt(to), opacity: 1 },
    { transform: boxAt(to), opacity: 0 },
  ], { duration: 640, easing: GLIDE, fill: 'forwards' }).finished.finally(() => { shade.remove(); root.classList.remove('is-growing'); });
  const parts = [...root.querySelectorAll('.set-nav__title, .set-nav__link, .set-main > * > *')].slice(0, 18);
  parts.forEach((p, i) => p.animate([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }],
    { duration: 420, delay: 160 + i * 26, easing: OUT, fill: 'backwards' }));
  root.querySelector('.set-nav__spy')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: 260, fill: 'backwards' });
}

export function closeSettings() {
  const back = returnTo && !isSettings(returnTo) ? returnTo : '#/library';
  returnTo = null;
  const btn = avatarEl();
  const from = card();
  const to = btn?.getBoundingClientRect();
  if (!calm() && from && to?.width) {
    const shade = h('div', { class: 'grow-layer grow-layer--top', 'aria-hidden': 'true' });
    document.body.append(shade);
    shade.animate([
      { transform: boxAt(from), opacity: 1 },
      { transform: boxAt(to), opacity: 0.35 },
    ], { duration: 400, easing: 'cubic-bezier(0.5, 0, 0.2, 1)', fill: 'forwards' }).finished.finally(() => shade.remove());
    btn.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.15)' }, { transform: 'scale(1)' }], { duration: 380, delay: 320, easing: OUT });
  }
  if (previousHash() === back) stepBack();
  else location.hash = back;
}

export function afterShow(root, { screen }) {
  const hash = location.hash;
  if (hash !== routeSeen) {
    routeSeen = hash;
    if (layer) closeMenu({ instant: true });
    if (!isSettings(hash) && screen !== 'settings') returnTo = null;
  }
  drawDot();
  if (growFrom && screen === 'settings') {
    const from = growFrom;
    growFrom = null;
    grow(root, from);
  }
}

export function profileKey(event) {
  if (!layer || event.altKey || event.ctrlKey || event.metaKey) return false;
  if (event.key === 'Escape') { dismiss({ focusBack: true }); return true; }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false;
  const items = [...layer.querySelectorAll('.pmenu button:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  const next = items[(i + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
  next?.focus();
  return true;
}

export function settingsKey(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || layer) return false;
  if (!isSettings(location.hash) || document.querySelector('[role="dialog"][aria-modal="true"]')) return false;
  const t = event.target;
  if (t?.closest?.('input, textarea, select, [contenteditable="true"]')) return false;
  const { params } = parseRoute(location.hash);
  if (params.section) { location.hash = '#/settings'; return true; }
  closeSettings();
  return true;
}

export const actions = {
  'profile-menu'() {
    if (layer) dismiss();
    else openMenu().catch(console.warn);
  },
  'profile-menu-close'() { dismiss({ focusBack: true }); },
  'profile-go'(el) {
    const to = el.dataset.go;
    const menu = layer?.querySelector('.pmenu');
    if (menu && !calm()) growFrom = menu.getBoundingClientRect();
    if (!isSettings(location.hash)) returnTo = location.hash || '#/library';
    if (location.hash === to) { growFrom = null; dismiss({ instant: true }); return; }
    closeMenu({ instant: true });
    layerGo(to);
  },
  'profile-whatsnew'() {
    markRead();
    closeMenu({ instant: true });
    layerGo('whatsnew.html#from-app');
  },
  'profile-look'(el) {
    const value = el.dataset.look;
    const group = el.closest('.pmenu__look');
    const at = LOOKS.findIndex(([v]) => v === value);
    for (const b of group?.querySelectorAll('.pmenu__look-btn') ?? []) b.setAttribute('aria-checked', String(b === el));
    const pill = group?.querySelector('.pmenu__pill');
    if (pill) pill.className = `pmenu__pill pmenu__pill--${at}`;
    const next = updateSettings({ appearance: value });
    switchTheme(next.appearance, el);
  },
  'profile-out-ask'() { confirmOut = true; redrawMenu(); },
  'profile-out-cancel'() { confirmOut = false; redrawMenu(); },
  async 'profile-out'(el) {
    dismiss({ instant: true, focusBack: true });
    await accountActions['account-out'](el);
  },
  'settings-close'() { closeSettings(); },
  'settings-back'(el) {
    const to = el.getAttribute('href');
    if (previousHash() === to) stepBack();
    else location.hash = to;
  },
};
