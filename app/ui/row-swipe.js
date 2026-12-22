import { EDGE_PX, isIphoneApp } from '../core/edge-swipe.js';

const START_PX = 10;
const ARM = 0.4;
const FLICK = 0.6;
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const still = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const buzz = () => { try { globalThis.navigator?.vibrate?.(10); } catch {  } };

let drag = null;

export function swipeStart(event) {
  if (event.button > 0 || drag) return;
  if (isIphoneApp() && event.clientX <= EDGE_PX) return;
  const row = event.target?.closest?.('[data-swipe]');
  if (!row || event.target.closest('input, textarea, select, [aria-expanded="true"]')) return;
  const front = row.querySelector('[data-swipe-front]') ?? row;
  drag = { row, front, id: event.pointerId, x0: event.clientX, y0: event.clientY, dx: 0, t: event.timeStamp, v: 0, moving: false, armed: false, anim: null };
}

function mark(row, dx, armed) {
  row.classList.toggle('is-right', dx > 0);
  row.classList.toggle('is-left', dx < 0);
  row.classList.toggle('is-armed', armed);
}
function unmark(row) { row.classList.remove('is-right', 'is-left', 'is-armed'); }

export function swipeMove(event) {
  if (!drag || event.pointerId !== drag.id) return;
  const raw = event.clientX - drag.x0;
  const dy = event.clientY - drag.y0;
  const only = drag.row.dataset.swipeOnly;
  const dx = only === 'left' ? Math.min(0, raw) : only === 'right' ? Math.max(0, raw) : raw;
  if (!drag.moving) {
    if (Math.abs(dy) > START_PX && Math.abs(dy) > Math.abs(raw)) { drag = null; return; }
    if (Math.abs(dx) < START_PX) return;
    drag.moving = true;
    drag.row.setPointerCapture?.(event.pointerId);
    drag.anim = drag.front.animate([{ transform: 'none' }], { duration: 1, fill: 'forwards' });
  }
  const dt = Math.max(1, event.timeStamp - drag.t);
  drag.v = (dx - drag.dx) / dt;
  drag.dx = dx;
  drag.t = event.timeStamp;
  const w = drag.row.getBoundingClientRect().width || 1;
  const armed = Math.abs(dx) > w * ARM;
  if (armed !== drag.armed) { if (armed) buzz(); drag.armed = armed; }
  mark(drag.row, dx, armed);
  drag.anim.effect.setKeyframes([{ transform: `translateX(${dx}px)` }]);
  event.preventDefault();
}

let swallowUntil = 0;
export const swipeSwallows = () => Date.now() < swallowUntil;

export function swipeEnd(event) {
  if (!drag || event.pointerId !== drag.id) return;
  const { row, front, dx, v, moving, anim } = drag;
  drag = null;
  if (!moving) return;
  swallowUntil = Date.now() + 400;
  const w = row.getBoundingClientRect().width || 1;
  const side = dx < 0 ? 'left' : 'right';
  const go = event.type !== 'pointercancel' && (Math.abs(dx) > w * ARM || (Math.abs(v) > FLICK && Math.abs(dx) > 24));
  const to = go ? `translateX(${dx < 0 ? -w : w}px)` : 'none';
  const slide = front.animate([{ transform: `translateX(${dx}px)` }, { transform: to }],
    { duration: still() ? 1 : go ? 160 : 240, easing: go ? 'cubic-bezier(0.3, 0, 0.8, 0.15)' : EASE, fill: 'forwards' });
  anim.cancel();
  slide.finished.then(() => {
    if (!go) { slide.cancel(); unmark(row); return; }
    row.querySelector(`[data-swipe-end="${side}"]`)?.click();
  }).catch(() => {});
}
