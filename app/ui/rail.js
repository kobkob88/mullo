import { disk } from '../core/disk.js';
import { foldWithMotion } from './fold.js';

const KEY = 'echo:rail';

function show(folded) {
  const root = document.documentElement;
  if (folded) root.dataset.rail = 'folded'; else delete root.dataset.rail;
  const toggle = document.querySelector('[data-action="rail-fold"]');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(!folded));
    const words = folded ? 'Expand menu' : 'Collapse menu';
    toggle.setAttribute('aria-label', words);
    toggle.title = `${words} ( [ )`;
  }
  for (const link of document.querySelectorAll('.tabbar__item[data-nav]')) {
    const name = link.querySelector('.tabbar__label')?.textContent.trim();
    link.removeAttribute('title');
    if (folded && name) link.dataset.tip = name; else delete link.dataset.tip;
  }
}

export function applyRail() {
  let folded = false;
  try { folded = disk.get(KEY, false) === true; } catch {  }
  show(folded);
}

export function toggleRail() {
  const folded = document.documentElement.dataset.rail !== 'folded';
  try { disk.set(KEY, folded); } catch {  }
  foldWithMotion(folded, () => show(folded));
}

export function railKey(event) {
  if (event.key !== '[' || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return false;
  if (!globalThis.matchMedia?.('(min-width: 900px)').matches) return false;
  const t = event.target;
  if (t?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return false;
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return false;
  toggleRail();
  return true;
}

export const actions = {
  'rail-fold'() { toggleRail(); },
};
