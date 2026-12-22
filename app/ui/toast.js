import { h, userText } from './dom.js';

let timer = null;
let outTimer = null;
let shownAt = 0;
const SCROLL_GRACE_MS = 800;
const OUT_MS = 180;

export function toast(message, { error = false, action = null } = {}) {
  const el = document.getElementById('toast');
  if (!el) return;
  clearTimeout(outTimer);
  const parts = [
    h('span', { class: 'toast__icon', 'aria-hidden': 'true' }, error ? '!' : '✓'),
    userText('span', message, { class: 'toast__text' }),
  ];
  if (action) parts.push(h('button', { type: 'button', class: 'toast__action', data: { action: action.name, ...(action.data ?? {}) } }, action.label));
  el.replaceChildren(...parts);
  el.classList.toggle('is-error', error);
  el.classList.remove('is-out', 'is-in');
  el.hidden = false;
  void el.offsetWidth;
  el.classList.add('is-in');
  shownAt = Date.now();
  clearTimeout(timer);
  timer = setTimeout(hideToast, action ? 8000 : error ? 6000 : 3500);
}

export function hideToast() {
  const el = document.getElementById('toast');
  clearTimeout(timer);
  if (!el || el.hidden) return;
  el.classList.remove('is-in');
  el.classList.add('is-out');
  clearTimeout(outTimer);
  outTimer = setTimeout(() => { el.hidden = true; el.classList.remove('is-out'); }, OUT_MS);
}

export function hideToastOnScroll() {
  if (Date.now() - shownAt > SCROLL_GRACE_MS) hideToast();
}

export function hideToastOnDrag() {
  const el = document.getElementById('toast');
  if (el && !el.hidden) hideToast();
}

export const actions = { 'toast-dismiss': hideToast };
