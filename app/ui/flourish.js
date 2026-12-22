import { h } from './dom.js';
import { calm, mark, take, skipNext } from './motion.js';

const SPRING = 'cubic-bezier(0.34, 1.3, 0.5, 1)';
const OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

let pillAt = null;
let pillAnim = null;
export function placeNavPill({ instant = false } = {}) {
  const bar = document.querySelector('.tabbar');
  if (!bar) return;
  let pill = bar.querySelector('.tabbar__pill');
  const on = bar.querySelector('.tabbar__item.is-active:not([hidden])');
  const desk = globalThis.matchMedia?.('(min-width: 900px)').matches;
  if (!on || !desk) { if (pill) pill.hidden = true; return; }
  if (!pill) {
    pill = h('span', { class: 'tabbar__pill', 'aria-hidden': 'true' });
    bar.prepend(pill);
  }
  const was = pill.hidden ? null : pillAt;
  pill.hidden = false;
  const now = { y: on.offsetTop, h: on.offsetHeight };
  const at = (p) => `translateY(${p.y}px) scaleY(${p.h / 40})`;
  const moving = !instant && was && (was.y !== now.y) && !calm();
  const next = pill.animate([{ transform: at(was ?? now) }, { transform: at(now) }], { duration: moving ? 380 : 0, easing: SPRING, fill: 'forwards' });
  if (pillAnim && pillAnim !== next) pillAnim.cancel();
  pillAnim = next;
  pillAt = now;
}

export function cascadeNext() {
  if (calm()) return;
  mark('cascade');
}
export const takeCascade = () => take('cascade');

const counts = new Map();
function roll(el, from, to) {
  if (calm() || !Number.isFinite(from) || !Number.isFinite(to)) return;
  el.animate([{ transform: 'translateY(-4px) scale(1.15)', color: '#b0406a' }, { transform: 'none' }], { duration: 520, easing: 'cubic-bezier(0.34, 1.9, 0.5, 1)' });
  const t0 = performance.now();
  const step = (now) => {
    if (!el.isConnected) return;
    const p = Math.min(1, (now - t0) / 420);
    el.textContent = String(Math.round(from + (to - from) * (1 - (1 - p) ** 3)));
    if (p < 1) requestAnimationFrame(step);
  };
  el.textContent = String(from);
  requestAnimationFrame(step);
}
export function rollCounts(root, scope, { fresh = false } = {}) {
  if (!root) return;
  if (fresh || !counts.has(scope)) counts.set(scope, new Map());
  const seen = counts.get(scope);
  for (const el of root.querySelectorAll('[data-count]')) {
    const key = el.dataset.count;
    const now = Number(el.textContent);
    const was = seen.get(key);
    seen.set(key, now);
    if (was !== undefined && was !== now) roll(el, was, now);
  }
}

function wordsIn(root) {
  const words = [...root.querySelectorAll('.answer__text.is-fresh .answer__w')];
  if (!words.length || calm()) return;
  const gap = Math.min(35, 2200 / words.length);
  words.forEach((w, i) => w.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: i * gap, easing: OUT, fill: 'backwards' }));
}

let backId = null;
export function slideBack(id) {
  if (calm()) return;
  backId = id;
  skipNext();
}
function rowBack(root) {
  if (!backId) return;
  const id = backId;
  backId = null;
  const input = [...root.querySelectorAll('.action-row__check input')].find((el) => el.dataset.id === id);
  const row = input?.closest('.action-row');
  if (!row) return;
  const shift = row.offsetHeight;
  row.animate([{ opacity: 0, transform: 'translateX(24px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 120, easing: OUT, fill: 'backwards' });
  row.animate([{ backgroundColor: 'color-mix(in srgb, var(--accent) 22%, transparent)' }, { backgroundColor: 'transparent' }], { duration: 1200, delay: 300 });
  for (const el of after(row, root)) el.animate({ translate: [`0 -${shift}px`, '0 0'] }, { duration: 360, easing: OUT });
}

export function after(el, root) {
  const out = [];
  for (let node = el; node && node !== root; node = node.parentElement) {
    for (let s = node.nextElementSibling; s; s = s.nextElementSibling) out.push(s);
  }
  return out;
}

export async function tickAway(row) {
  if (calm()) return;
  row.classList.add('is-ticked');
  await wait(420);
  const root = row.closest('.view') ?? document.getElementById('view');
  const shift = row.offsetHeight;
  const below = after(row, root);
  await row.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${row.dir === 'rtl' ? -24 : 24}px)` }],
    { duration: 220, easing: 'ease-in', fill: 'forwards' }).finished.catch(() => {});
  await Promise.all(below.map((el) => el.animate({ translate: ['0 0', `0 -${shift}px`] }, { duration: 300, easing: OUT, fill: 'forwards' }).finished.catch(() => {})));
  skipNext();
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function afterDraw(root, { newScreen = false } = {}) {
  rollCounts(root, 'view', { fresh: newScreen });
  wordsIn(root);
  rowBack(root);
}
