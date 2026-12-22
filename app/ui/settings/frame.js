import { h } from '../dom.js';
import { calm } from '../motion.js';
import { parseRoute } from '../router.js';

export const GROUP_OF = {
  account: 'plan', 'mullo-account': 'plan', subscription: 'plan',
  languages: 'rec', names: 'rec', memory: 'rec', 'memory-import': 'rec', 'memory-build': 'rec', 'memory-history': 'rec', summaries: 'rec',
  tasks: 'tasks',
  'mullo-ai': 'ai', teach: 'ai',
  notifications: 'notify',
  connections: 'conn', google: 'conn', 'google-calendar': 'conn', 'google-tasks': 'conn', 'claude-requests': 'conn',
  'keep-audio': 'priv', 'server-keep': 'priv', 'on-phone': 'priv', storage: 'priv',
  appearance: 'disp',
  report: 'help',
  developers: 'dev', ai: 'dev',
};

export const framedHash = (hash) => /^#\/settings(?:\/(?!admin-)[\w-]+)?$/.test(String(hash ?? ''));

const SPRING = 'cubic-bezier(0.34, 1.3, 0.5, 1)';
let spyId = null;
let spyAt = 0;
let spyAnim = null;
let holdUntil = 0;
let jumpTo = null;
let watchers = [];
let shown = null;

export function frame(groups, page, section) {
  const lit = section ? GROUP_OF[section] ?? null : spyId ?? groups[0]?.id ?? null;
  return h('div', { class: 'set-frame' },
    h('nav', { class: 'set-nav', 'aria-label': 'Settings sections' },
      h('p', { class: 'set-nav__title', 'aria-hidden': 'true' }, 'Settings'),
      h('div', { class: 'set-nav__links' },
        h('span', { class: 'set-nav__spy', 'aria-hidden': 'true', hidden: !groups.some((g) => g.id === lit) }),
        groups.map((g) => h('button', {
          type: 'button', class: ['set-nav__link', g.id === lit && 'is-on'], 'aria-current': g.id === lit ? 'true' : null,
          data: { action: 'settings-jump', group: g.id },
        }, g.title)))),
    h('div', { class: 'set-main' }, page));
}

const headBottom = () => document.querySelector('.shell-head')?.getBoundingClientRect().bottom ?? 0;
const navShown = (root) => Boolean(root.querySelector('.set-nav')?.offsetParent);

function setSpy(root, id, animate) {
  const links = root.querySelector('.set-nav__links');
  const link = links?.querySelector(`[data-group="${id}"]`);
  if (!link) return;
  spyId = id;
  for (const el of links.querySelectorAll('.set-nav__link')) {
    const on = el === link;
    el.classList.toggle('is-on', on);
    if (on) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current');
  }
  const spy = links.querySelector('.set-nav__spy');
  if (!spy) return;
  spy.hidden = false;
  const to = link.offsetTop;
  const from = animate ? spyAt : to;
  spyAt = to;
  const next = spy.animate([{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }],
    { duration: animate && !calm() && from !== to ? 420 : 0, easing: SPRING, fill: 'forwards' });
  if (spyAnim && spyAnim !== next) spyAnim.cancel();
  spyAnim = next;
}

function follow(root) {
  if (performance.now() < holdUntil || !root.isConnected) return;
  const groups = [...root.querySelectorAll('.set-main [data-group]')];
  if (!groups.length) return;
  const line = headBottom() + 120;
  let id = groups[0].dataset.group;
  for (const g of groups) if (g.getBoundingClientRect().top <= line) id = g.dataset.group;
  const end = document.documentElement;
  if (innerHeight + scrollY >= end.scrollHeight - 4) id = groups.at(-1).dataset.group;
  if (id !== spyId || !root.querySelector('.set-nav__link.is-on')) setSpy(root, id, true);
}

function scrollToGroup(root, id, smooth) {
  const g = root.querySelector(`.set-main [data-group="${id}"]`);
  if (!g) return;
  const top = g.getBoundingClientRect().top + scrollY - headBottom() - 16;
  scrollTo({ top: Math.max(0, top), behavior: smooth && !calm() ? 'smooth' : 'auto' });
}

function stopWatching() {
  for (const w of watchers) w.disconnect();
  watchers = [];
  shown = null;
}

export function afterFrame(root, { screen, section }) {
  stopWatching();
  if (screen !== 'settings' || !root.querySelector('.set-frame')) return;
  if (section) {
    const id = GROUP_OF[section];
    if (id && navShown(root)) setSpy(root, id, false);
    return;
  }
  if (jumpTo) {
    const id = jumpTo;
    jumpTo = null;
    holdUntil = performance.now() + 400;
    scrollToGroup(root, id, false);
    if (navShown(root)) setSpy(root, id, false);
  } else if (navShown(root)) {
    const was = spyId;
    spyId = null;
    follow(root);
    if (!spyId) spyId = was;
  }
  if (!navShown(root) || typeof IntersectionObserver !== 'function') return;
  shown = root;
  const look = () => { if (shown === root) follow(root); };
  const band = new IntersectionObserver(look, { rootMargin: `-${Math.round(headBottom())}px 0px -55% 0px` });
  for (const g of root.querySelectorAll('.set-main [data-group]')) band.observe(g);
  const bottom = new IntersectionObserver(look);
  const end = root.querySelector('.set-main .set-version:last-of-type');
  if (end) bottom.observe(end);
  watchers = [band, bottom];
}

export const actions = {
  'settings-jump'(el) {
    const id = el.dataset.group;
    const route = parseRoute(location.hash);
    const root = el.closest('.view') ?? document.getElementById('view');
    if (route.screen === 'settings' && !route.params.section) {
      holdUntil = performance.now() + 900;
      setSpy(root, id, true);
      scrollToGroup(root, id, true);
      return;
    }
    jumpTo = id;
    spyId = id;
    location.hash = '#/settings';
  },
};
