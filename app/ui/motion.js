import { h } from './dom.js';

const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const MOVE_MS = 340;

const marks = new Set();
export function mark(key) { marks.add(key); }
export function take(key) { return marks.delete(key); }

export const calm = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;

const LEAVE_MS = 170;
let leaving = false;
export function leaveThen(selector, done) {
  const els = globalThis.document ? [...document.querySelectorAll(selector)] : [];
  if (!els.length || calm()) { done(); return; }
  if (leaving) return;
  leaving = true;
  for (const el of els) el.classList.add('is-leaving');
  setTimeout(() => { leaving = false; done(); }, LEAVE_MS);
}

const lastSeen = new Map();
let skip = false;

export function skipNext() { skip = true; }

export function measure(root) {
  const out = new Map();
  if (skip || calm()) { skip = false; return out; }
  for (const el of root.querySelectorAll('[data-flip]')) {
    const box = el.getBoundingClientRect();
    out.set(el.dataset.flip, box);
    if (el.dataset.flipMode !== 'morph') lastSeen.set(el.dataset.flip, box);
  }
  return out;
}

export function pinPoint(root) {
  for (const el of root.querySelectorAll('[data-flip]')) {
    if (el.querySelector('[data-flip]')) continue;
    const box = el.getBoundingClientRect();
    if (box.height && box.top >= 0 && box.top < innerHeight) return { key: el.dataset.flip, top: box.top };
  }
  return null;
}

export function holdPin(root, pin) {
  if (!pin || scrollY === 0) return;
  const el = [...root.querySelectorAll('[data-flip]')].find((x) => x.dataset.flip === pin.key);
  if (!el) return;
  const shift = el.getBoundingClientRect().top - pin.top;
  if (Math.abs(shift) >= 1) scrollBy(0, shift);
}

const unseen = (a, b) => (a.bottom < 0 || a.top > innerHeight) && (b.bottom < 0 || b.top > innerHeight);

export function play(root, before) {
  if (!before.size) return;
  const moved = new Map();
  const cascading = root.querySelector('.is-cascade');
  for (const el of root.querySelectorAll('[data-flip]')) {
    if (cascading?.contains(el) && el.dataset.flipMode !== 'slide') continue;
    const was = before.get(el.dataset.flip);
    if (!was) {
      if (el.dataset.flipMode === 'size') el.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: EASE });
      continue;
    }
    const now = el.getBoundingClientRect();
    if (unseen(was, now)) continue;
    const parent = el.parentElement?.closest('[data-flip]');
    const [px, py] = moved.get(parent) ?? [0, 0];
    const dx = was.left - now.left - px;
    const dy = was.top - now.top - py;
    moved.set(el, [dx + px, dy + py]);
    const mode = el.dataset.flipMode ?? 'move';
    const timing = { duration: MOVE_MS, easing: EASE };
    if (mode === 'morph') {
      if (Math.abs(was.height - now.height) < 2) continue;
      el.animate([
        { clipPath: inset(was, now, 26), opacity: 0.6 },
        { clipPath: 'inset(0 round 24px 24px 0 0)', opacity: 1 },
      ], { duration: 380, easing: EASE });
    } else if (mode === 'slide') {
      if (Math.abs(dx) < 1 && Math.abs(was.width - now.width) < 1) continue;
      el.animate([
        { transformOrigin: 'left center', transform: `translateX(${was.left - now.left}px) scaleX(${was.width / now.width})` },
        { transformOrigin: 'left center', transform: 'none' },
      ], timing);
    } else if (mode === 'size' && Math.abs(was.height - now.height) > 1) {
      el.animate([
        { height: `${was.height}px`, transform: `translate(${dx}px, ${dy}px)` },
        { height: `${now.height}px`, transform: 'none' },
      ], timing);
    } else if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], timing);
    }
  }
}

export async function shrinkInto(el, key, fade = null) {
  const target = lastSeen.get(key);
  if (!el || !target || calm()) return;
  const now = el.getBoundingClientRect();
  const out = { duration: 260, easing: 'cubic-bezier(0.3, 0, 0.8, 0.15)', fill: 'forwards' };
  fade?.animate([{ opacity: 1 }, { opacity: 0 }], out);
  await el.animate([
    { clipPath: 'inset(0 round 24px 24px 0 0)', opacity: 1 },
    { clipPath: inset(target, now, 26), opacity: 0.4 },
  ], out).finished.catch(() => {});
  skipNext();
}

function inset(was, now, radius) {
  const top = Math.max(0, was.top - now.top);
  const left = Math.max(0, was.left - now.left);
  const right = Math.max(0, now.right - was.right);
  const bottom = Math.max(0, now.bottom - was.bottom);
  return `inset(${top}px ${right}px ${bottom}px ${left}px round ${radius}px)`;
}

let flyer = null;

export function flyHome(button, go) {
  if (calm() || !button) { go(); return; }
  flyer?.remove();
  flyer = h('div', { class: 'fab fab--flyer', 'aria-hidden': 'true' }, h('span', { class: 'fab__dot' }));
  document.body.append(flyer);
  go();
}

export const flying = () => flyer !== null;

export function land(root) {
  if (!flyer || !location.hash.startsWith('#/record')) return;
  const me = flyer;
  flyer = null;
  const from = me.getBoundingClientRect();
  const target = root.querySelector('[data-landing="record"]');
  const to = target?.getBoundingClientRect();
  const done = () => { me.remove(); target?.classList.remove('is-awaiting'); };
  if (!to || !to.width) {
    me.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.6)' }], { duration: 220, easing: EASE, fill: 'forwards' }).finished.finally(done);
    return;
  }
  target.classList.add('is-awaiting');
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const s = to.width / from.width;
  me.animate([
    { transform: 'none' },
    { offset: 0.55, transform: `translate(${dx * 0.8}px, ${dy * 0.45}px) scale(${(1 + s) / 2})` },
    { transform: `translate(${dx}px, ${dy}px) scale(${s})` },
  ], { duration: 460, easing: 'cubic-bezier(0.3, 0, 0, 1)', fill: 'forwards' }).finished.finally(done);
  me.firstChild?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: EASE, fill: 'forwards' });
}

export const adminPageHash = (hash) => /^#\/settings\/admin-/.test(String(hash ?? ''));

export function depth(hash) {
  const parts = String(hash ?? '').replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'actions') return 1;
  return Math.max(1, parts.length);
}
