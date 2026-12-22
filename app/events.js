import { dragStart, dragMove, dragEnd } from './ui/sheet-drag.js';
import { edgeSwipe } from './core/edge-swipe.js';
import { splitStart, splitMove, splitEnd, splitKey, splitReset } from './ui/split-drag.js';
import { swipeStart, swipeMove, swipeEnd, swipeSwallows } from './ui/row-swipe.js';

const handlers = new Map();
let reportError = (err) => console.error(err);

export function registerActions(map) {
  for (const [name, fn] of Object.entries(map)) {
    if (handlers.has(name)) throw new Error(`Action "${name}" is registered twice`);
    handlers.set(name, fn);
  }
}

function defaultEvent(el) {
  const tag = el.tagName;
  if (tag === 'FORM') return 'submit';
  if (tag === 'SELECT') return 'change';
  if (tag === 'TEXTAREA') return 'input';
  if (tag === 'INPUT') {
    const type = (el.getAttribute('type') ?? 'text').toLowerCase();
    if (['checkbox', 'radio', 'file', 'date', 'time', 'range', 'color'].includes(type)) return 'change';
    if (['button', 'submit', 'reset'].includes(type)) return 'click';
    return 'input';
  }
  return 'click';
}

const HOLD_MS = 500;
const HOLD_MOVE_PX = 10;
let holdTimer = null;
let holdFrom = null;
let swallowClickUntil = 0;
let lastHold = 0;
function runHold(el, event) {
  if (Date.now() - lastHold < 1000) return;
  const fn = handlers.get(el.dataset.hold);
  if (!fn) return;
  lastHold = Date.now();
  swallowClickUntil = Date.now() + 800;
  Promise.resolve().then(() => fn(el, event)).catch((err) => reportError(err, el.dataset.hold));
}
function holdStart(event) {
  const el = event.target?.closest?.('[data-hold]');
  if (!el || event.button > 0) return;
  clearTimeout(holdTimer);
  holdFrom = { x: event.clientX, y: event.clientY };
  holdTimer = setTimeout(() => { holdTimer = null; runHold(el, event); }, HOLD_MS);
}
function holdMove(event) {
  if (!holdTimer || !holdFrom) return;
  if (Math.hypot(event.clientX - holdFrom.x, event.clientY - holdFrom.y) > HOLD_MOVE_PX) holdEnd();
}
function holdEnd() { clearTimeout(holdTimer); holdTimer = null; holdFrom = null; }

let magnet = null;
let magnetAnim = null;
let magnetAt = 'none';
const MAGNET_OK = () => globalThis.matchMedia?.('(hover: hover) and (pointer: fine)').matches && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
function magnetMove(event) {
  if (event.pointerType && event.pointerType !== 'mouse') return;
  const el = event.target?.closest?.('[data-magnet]') ?? null;
  if (magnet && magnet !== el) {
    const settle = magnet.animate([{ transform: magnetAt }, { transform: 'none' }], { duration: 300, easing: 'cubic-bezier(0.34, 1.56, 0.5, 1)', fill: 'forwards' });
    magnetAnim?.cancel();
    settle.finished.then(() => settle.cancel(), () => {});
    magnet = null;
    magnetAnim = null;
  }
  if (!el || !MAGNET_OK()) return;
  const r = el.getBoundingClientRect();
  const x = (event.clientX - r.left - r.width / 2) * 0.2;
  const y = (event.clientY - r.top - r.height / 2) * 0.2;
  const to = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  const next = el.animate([{ transform: magnet === el ? magnetAt : 'none' }, { transform: to }], { duration: 120, easing: 'ease-out', fill: 'forwards' });
  if (magnetAnim && magnetAnim !== next) magnetAnim.cancel();
  magnetAt = to;
  magnet = el;
  magnetAnim = next;
}

function dispatch(event) {
  if (event.type === 'click' && Date.now() < swallowClickUntil) { swallowClickUntil = 0; event.preventDefault(); return; }
  if (event.type === 'click' && event.isTrusted && swipeSwallows()) { event.preventDefault(); return; }
  if (event.type === 'contextmenu') {
    const held = event.target?.closest?.('[data-hold]');
    if (held) { event.preventDefault(); runHold(held, event); return; }
  }
  const el = event.target?.closest?.('[data-action]');
  if (!el) return;
  const wanted = el.dataset.on || defaultEvent(el);
  if (wanted !== event.type) return;
  const fn = handlers.get(el.dataset.action);
  if (!fn) {
    console.warn(`No handler for data-action="${el.dataset.action}"`);
    return;
  }
  if (event.type === 'submit' || event.type === 'contextmenu' || (event.type === 'click' && el.tagName === 'A')) event.preventDefault();
  Promise.resolve()
    .then(() => fn(el, event))
    .catch((err) => reportError(err, el.dataset.action));
}

export function installEdgeSwipe(onSwipe) {
  const finger = edgeSwipe();
  document.addEventListener('touchstart', finger.start, { passive: true });
  document.addEventListener('touchmove', finger.move, { passive: true });
  document.addEventListener('touchend', (e) => { if (finger.end(e)) onSwipe(); }, { passive: true });
  document.addEventListener('touchcancel', finger.cancel, { passive: true });
}

export function installPageBack(link, goBack) {
  link.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    goBack();
  });
}

export function onPageLeft(fn) { window.addEventListener('pagehide', fn, { once: true }); }

export function installEvents({ onRoute, onBack, onFocus, onConnectivity, onIdle, onWatch, onGoogle, onStore, onLeaveMullo, onReminderTap, onPush, onScroll, onDrag, onKey, onDraft, noteDrag, onNav, onPress, isBusy, onError }) {
  if (onError) reportError = onError;
  document.addEventListener('keydown', (e) => { if (splitKey(e) || onKey?.(e)) e.preventDefault(); });
  for (const type of ['click', 'change', 'input', 'submit', 'contextmenu']) document.addEventListener(type, dispatch);
  document.addEventListener('pointerdown', holdStart);
  document.addEventListener('pointermove', holdMove);
  for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'scroll']) document.addEventListener(type, holdEnd, true);
  document.addEventListener('pointerdown', dragStart);
  document.addEventListener('pointermove', dragMove, { passive: false });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, dragEnd);
  document.addEventListener('pointerdown', swipeStart);
  document.addEventListener('pointermove', swipeMove, { passive: false });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, swipeEnd);
  document.addEventListener('pointerdown', splitStart);
  document.addEventListener('pointermove', splitMove);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, splitEnd);
  document.addEventListener('dblclick', splitReset);
  document.addEventListener('pointermove', magnetMove, { passive: true });
  if (onPress) document.addEventListener('pointerdown', (e) => onPress(e.target), true);
  if (onNav) document.addEventListener('click', (e) => { const tab = e.target?.closest?.('.tabbar__item[data-nav]'); if (tab) onNav(tab.dataset.nav); }, true);
  if (noteDrag) {
    document.addEventListener('dragstart', (e) => noteDrag.start(e));
    document.addEventListener('dragover', (e) => noteDrag.over(e));
    document.addEventListener('dragleave', (e) => noteDrag.leave(e));
    document.addEventListener('drop', (e) => { Promise.resolve(noteDrag.drop(e)).catch((err) => reportError(err, 'note-drag')); });
    document.addEventListener('dragend', () => noteDrag.end());
  }
  document.addEventListener('submit', (e) => { if (!e.target.closest('[data-action]')) e.preventDefault(); });
  document.addEventListener('input', (e) => { if (e.target?.dataset?.draft) onDraft?.(e.target); });
  let held = false;
  let idleAfterTap = false;
  const tapEnded = () => {
    held = false;
    if (idleAfterTap) { idleAfterTap = false; setTimeout(() => onIdle?.(), 0); }
  };
  document.addEventListener('pointerdown', () => { held = true; }, true);
  document.addEventListener('pointerup', tapEnded, true);
  document.addEventListener('pointercancel', tapEnded, true);
  document.addEventListener('focusout', () => { if (held) idleAfterTap = true; else onIdle?.(); });
  for (const type of ['pause', 'ended']) document.addEventListener(type, () => onIdle?.(), true);

  window.addEventListener('hashchange', () => onRoute?.());
  window.addEventListener('popstate', () => onBack?.());
  window.addEventListener('focus', () => onFocus?.());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') onFocus?.(); });
  window.addEventListener('online', () => onConnectivity?.());
  window.addEventListener('offline', () => onConnectivity?.());
  window.addEventListener('mullo-watch', () => onWatch?.());
  window.addEventListener('mullo-google', (e) => onGoogle?.(e.detail));
  window.addEventListener('mullo-store', (e) => onStore?.(e.detail));
  window.addEventListener('mullo-leave-server', () => onLeaveMullo?.());
  window.addEventListener('mullo-reminder', () => onReminderTap?.());
  window.addEventListener('mullo-push', () => onPush?.());
  window.addEventListener('scroll', () => onScroll?.(), { passive: true });
  document.addEventListener('touchmove', () => onDrag?.(), { passive: true });
  window.addEventListener('wheel', () => onDrag?.(), { passive: true });
  window.addEventListener('beforeunload', (e) => { if (isBusy?.()) e.preventDefault(); });
  window.addEventListener('unhandledrejection', (e) => reportError(e.reason));
}
