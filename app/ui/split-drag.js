import { disk } from '../core/disk.js';

const KEY = 'echo:list-w';
export const LIST_W = { min: 260, max: 640, start: 340, step: 20 };

let held = null;
let drag = null;

export const clampWidth = (px) => Math.round(Math.min(LIST_W.max, Math.max(LIST_W.min, Number(px) || LIST_W.start)));

export function listWidth() {
  try { return clampWidth(disk.get(KEY, LIST_W.start)); } catch { return LIST_W.start; }
}

function show(px) {
  const root = document.documentElement;
  if (!root.animate) return;
  if (!held) held = root.animate([{ '--list-w': `${px}px` }], { duration: 1, fill: 'forwards' });
  else held.effect.setKeyframes([{ '--list-w': `${px}px` }]);
  const handle = document.querySelector('.lib-split__handle');
  handle?.setAttribute('aria-valuenow', String(px));
}

function keep(px) {
  try { if (px === LIST_W.start) disk.remove(KEY); else disk.set(KEY, px); } catch {  }
}

export function applyListWidth() { show(listWidth()); }

function widthAt(handle, x) {
  const list = handle.parentElement?.querySelector('.lib-split__list');
  if (!list) return null;
  const box = list.getBoundingClientRect();
  return getComputedStyle(list).direction === 'rtl' ? box.right - x : x - box.left;
}

export function splitStart(event) {
  if (event.button > 0 || drag) return;
  const handle = event.target?.closest?.('.lib-split__handle');
  if (!handle) return;
  drag = { handle, id: event.pointerId, px: listWidth() };
  handle.setPointerCapture?.(event.pointerId);
  handle.classList.add('is-dragging');
  event.preventDefault();
}

export function splitMove(event) {
  if (!drag || event.pointerId !== drag.id) return;
  const w = widthAt(drag.handle, event.clientX);
  if (w == null) return;
  drag.px = clampWidth(w);
  show(drag.px);
}

export function splitEnd(event) {
  if (!drag || event.pointerId !== drag.id) return;
  drag.handle.classList.remove('is-dragging');
  keep(drag.px);
  drag = null;
}

export function splitReset(event) {
  if (!event.target?.closest?.('.lib-split__handle')) return;
  show(LIST_W.start);
  keep(LIST_W.start);
}

export function splitKey(event) {
  if (!event.target?.matches?.('.lib-split__handle')) return false;
  const dir = getComputedStyle(event.target).direction === 'rtl' ? -1 : 1;
  const now = listWidth();
  const next = {
    ArrowRight: now + LIST_W.step * dir, ArrowLeft: now - LIST_W.step * dir,
    Home: LIST_W.min, End: LIST_W.max,
  }[event.key];
  if (next === undefined) return false;
  const px = clampWidth(next);
  show(px);
  keep(px);
  return true;
}
