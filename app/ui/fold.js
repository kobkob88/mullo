import { h, userText } from './dom.js';
import { calm } from './motion.js';
import { UNTAGGED } from '../domain/folders.js';
import { placeNavPill } from './flourish.js';

const SHUT = 'cubic-bezier(0.65, 0, 0.35, 1)';
const OPEN = 'cubic-bezier(0.16, 1, 0.3, 1)';
const FLY = 'cubic-bezier(0.45, 0, 0.2, 1)';
const POP = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

let busy = false;
export const folding = () => busy;

const shown = (el) => Boolean(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
const desk = () => Boolean(globalThis.matchMedia?.('(min-width: 900px)').matches);
const framed = () => Boolean(document.documentElement.dataset.shell != null && globalThis.matchMedia?.('(min-width: 900px) and (hover: hover) and (pointer: fine)').matches);

function tagBox(el) {
  const name = el.querySelector('.side-tag__name') ?? el.querySelector('span');
  const n = el.querySelector('.side-tag__n, .pill__n');
  return { id: el.dataset.tag ?? '', el, r: el.getBoundingClientRect(), label: name?.textContent ?? '', n: n?.textContent ?? '', none: el.classList.contains('side-tag--none') || el.dataset.tag === UNTAGGED };
}
const sideTags = () => [...document.querySelectorAll('#side-tags .side-tag[data-tag]')].filter(shown).map(tagBox);
const chipTags = () => [...document.querySelectorAll('#view .tag-chip[data-tag]')].filter((el) => el.dataset.tag && shown(el)).map(tagBox);

const ROW = { backgroundColor: 'rgba(255, 255, 255, 0)', color: '#e3cfd6', borderColor: 'rgba(255, 255, 255, 0)' };
function chipLook(el) {
  if (!el) return { backgroundColor: 'rgba(255, 255, 255, 0.9)', color: '#12181e', borderColor: 'rgba(0, 0, 0, 0.1)' };
  const s = getComputedStyle(el);
  return { backgroundColor: s.backgroundColor, color: s.color, borderColor: s.borderColor };
}

function fly(from, to, i, toChip, chipColours) {
  const label = to.label || from.label;
  const n = to.n || from.n;
  const ghost = h('div', { class: ['fold-ghost', toChip ? 'fold-ghost--chip' : 'fold-ghost--row', to.none && 'fold-ghost--none'], 'aria-hidden': 'true' },
    toChip ? null : h('span', { class: 'fold-ghost__dot' }), userText('span', label, { class: 'fold-ghost__name' }), n ? h('span', { class: 'fold-ghost__n' }, n) : null);
  document.body.append(ghost);
  const gh = ghost.offsetHeight;
  const at = (r) => `translate(${Math.round(r.left)}px, ${Math.round(r.top + r.height / 2 - gh / 2)}px)`;
  const timing = { duration: 600, delay: i * 35, easing: FLY, fill: 'both' };
  const move = ghost.animate([{ transform: at(from.r) }, { transform: at(to.r) }], timing);
  const paint = toChip
    ? [{ ...ROW }, { offset: 0.22, ...chipColours }, { ...chipColours }]
    : [{ ...chipColours }, { offset: 0.45, ...chipColours }, { offset: 0.85, ...ROW }, { ...ROW }];
  ghost.animate(paint, { ...timing, easing: 'linear' });
  return move.finished.catch(() => {}).then(() => {
    to.el.classList.remove('is-landing');
    if (!to.el.isConnected) { ghost.remove(); return; }
    to.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
    return ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' })
      .finished.catch(() => {}).then(() => ghost.remove());
  });
}

export function foldWithMotion(closing, apply) {
  if (busy) return;
  if (calm() || !desk()) { apply(); return; }
  const bar = document.querySelector('.tabbar');
  const view = document.getElementById('view');
  if (!bar || !view) { apply(); return; }
  busy = true;
  const head = document.querySelector('.shell-head');
  const items = [...bar.querySelectorAll('.tabbar__item:not([hidden]), .tabbar__pill')];
  const root = document.documentElement;

  const w0 = bar.getBoundingClientRect().width;
  const left0 = view.getBoundingClientRect().left;
  const headLeft0 = head?.getBoundingClientRect().left ?? 0;
  const tops0 = items.map((el) => el.getBoundingClientRect().top);
  const from = closing ? sideTags() : chipTags();
  const colours = chipLook(closing ? null : from[0]?.el);

  apply();
  placeNavPill({ instant: true });
  bar.classList.add('is-folding');
  const w1 = bar.getBoundingClientRect().width;
  const left1 = view.getBoundingClientRect().left;
  const headLeft1 = head?.getBoundingClientRect().left ?? 0;
  const tops1 = items.map((el) => el.getBoundingClientRect().top);
  const to = closing ? chipTags() : sideTags();
  const landing = closing ? chipLook(to[0]?.el) : colours;

  const glide = { duration: closing ? 480 : 560, easing: closing ? SHUT : OPEN };
  const runs = [bar.animate({ width: [`${w0}px`, `${w1}px`] }, glide).finished];
  const dx = left0 - left1;
  if (Math.abs(dx) > 0.5) {
    runs.push(view.animate({ translate: [`${dx}px 0`, '0 0'] }, glide).finished);
    if (head) head.animate({ translate: [`${headLeft0 - headLeft1}px 0`, '0 0'] }, glide);
    if (framed()) {
      const frame = parseFloat(getComputedStyle(root).getPropertyValue('--frame')) || 0;
      const sx = (innerWidth - w0 - frame) / Math.max(1, innerWidth - w1 - frame);
      const card = { transformOrigin: 'right center' };
      for (const [el, pseudo] of [[document.body, '::before'], [root, '::before'], [root, '::after']]) {
        try { el.animate([{ ...card, transform: `scaleX(${sx})` }, { ...card, transform: 'none' }], { ...glide, pseudoElement: pseudo }); } catch {  }
      }
    }
  }
  items.forEach((el, i) => {
    const dy = tops0[i] - tops1[i];
    if (Math.abs(dy) > 0.5) el.animate({ translate: [`0 ${dy}px`, '0 0'] }, glide);
  });
  if (!closing) {
    bar.querySelector('.tabbar__brand-rest')?.animate([{ opacity: 0, transform: 'translateX(-12px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 120, easing: POP, fill: 'backwards' });
    [...bar.querySelectorAll('.tabbar__label')].forEach((l, i) => l.animate([{ opacity: 0, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: 140 + i * 30, easing: POP, fill: 'backwards' }));
  }

  const pairs = from.map((f) => [f, to.find((t) => t.id === f.id)]).filter(([, t]) => t);
  for (const t of to) t.el.classList.add('is-landing');
  pairs.forEach(([f, t], i) => runs.push(fly(f, t, i, closing, closing ? landing : colours)));
  for (const t of to) {
    if (pairs.some(([, p]) => p === t)) continue;
    t.el.classList.remove('is-landing');
    t.el.animate([{ opacity: 0, transform: 'scale(0.6)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: 260, easing: 'cubic-bezier(0.34, 1.56, 0.5, 1)', fill: 'backwards' });
  }
  const extras = closing ? [...view.querySelectorAll('.tag-chip:not([data-tag]), .tag-chip[data-tag=""]')] : [...bar.querySelectorAll('.side-tag--tool, .side-tag-beta')];
  for (const el of extras) el.animate([{ opacity: 0, transform: 'scale(0.8)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 300, easing: POP, fill: 'backwards' });

  Promise.all(runs).finally(() => {
    bar.classList.remove('is-folding');
    for (const t of to) t.el.classList.remove('is-landing');
    busy = false;
  });
}
