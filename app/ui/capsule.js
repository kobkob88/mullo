import { h } from './dom.js';
import { formatClock } from '../core/dates.js';
import { capWarning } from '../core/ai-plan.js';

const ASK = {
  library: { label: 'Ask', caption: 'all notes', name: 'Ask about all your notes', action: 'capsule-ask-notes' },
  actions: { label: 'Ask', caption: 'all notes', name: 'Ask about all your notes', action: 'capsule-ask-all' },
  recording: { label: 'Ask', caption: 'this note first', name: 'Ask, this note first', action: 'rec-chat-open' },
};
const WRITE = { label: 'Write', caption: 'a note', name: 'Write a note', action: 'capsule-ask-notes' };
const UPDATE = { label: 'Add an update', caption: 'this note', name: 'Add an update to this note', action: 'rec-chat-open' };
const NONE = new Set(['settings', 'record', 'welcome']);

export function capsuleModel({ screen, live = null, undo = false, canAsk = false, noteTabs = [], tag = null }) {
  if (screen === 'record') return null;
  if (live) return { live, undo };
  if (NONE.has(screen)) return null;
  if (screen === 'recording') {
    return { ask: noteTabs.includes('ask') ? ASK.recording : noteTabs.includes('update') ? UPDATE : null, note: true };
  }
  const ask = canAsk ? ASK[screen] ?? null : screen === 'library' ? WRITE : null;
  if (ask && canAsk && tag) return { ask: { ...ask, label: `Ask about ${tag}`, caption: tag, name: `Ask about ${tag}` }, note: false };
  return { ask, note: false };
}

const WAVE = 7;
const SVG = 'http://www.w3.org/2000/svg';
function askIcon() {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ class: 'capsule__icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG, 'path');
  for (const [k, v] of Object.entries({ d: 'M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V16.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5z', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linejoin': 'round', fill: 'none' })) path.setAttribute(k, v);
  svg.append(path);
  return svg;
}

let tick = null;
let wave = [];
let timeEl = null;

export function drawCapsule(dock, model, getLive) {
  clearInterval(tick);
  tick = null;
  timeEl = null;
  wave = [];
  dock.hidden = !model;
  dock.classList.remove('is-compact');
  if (!model) { dock.replaceChildren(); return; }
  if (model.live) {
    const { live, undo } = model;
    const paused = live.state === 'paused';
    const saving = live.state === 'saving';
    timeEl = h('span', { class: 'capsule__time', role: 'timer' }, formatClock(live.elapsed));
    wave = Array.from({ length: WAVE }, () => h('span', { class: 'capsule__bar' }));
    dock.replaceChildren(h('div', { class: 'capsule capsule--live' },
      h('button', {
        type: 'button', class: 'capsule__live', 'aria-label': saving ? 'Saving the recording' : 'Recording, open it',
        data: { action: 'capsule-open-record' },
      }, h('span', { class: ['capsule__rec', paused && 'is-paused'], 'aria-hidden': 'true' }), timeEl,
      h('span', { class: 'capsule__wave', 'aria-hidden': 'true' }, wave)),
      undo
        ? h('button', { type: 'button', class: 'capsule__undo', data: { action: 'record-undo' } }, 'Undo')
        : h('button', {
          type: 'button', class: 'capsule__pause', 'aria-label': paused ? 'Resume' : 'Pause', disabled: saving,
          data: { action: 'record-pause' },
        }, h('span', { class: paused ? 'capsule__play' : 'capsule__bars', 'aria-hidden': 'true' })),
      h('button', {
        type: 'button', class: 'capsule__dot capsule__dot--stop', 'aria-label': 'Stop and save', disabled: saving,
        data: { action: 'record-stop' },
      }, h('span', { class: 'capsule__square', 'aria-hidden': 'true' }))));
    tick = setInterval(() => {
      const now = getLive();
      if (!now || !timeEl) return;
      timeEl.textContent = formatClock(now.elapsed);
      const late = capWarning(now.elapsed, now.cap ?? null) === 'over';
      if (timeEl.classList.contains('is-late') !== late) timeEl.classList.toggle('is-late', late);
      wave.forEach((bar, i) => {
        const level = now.state === 'recording' ? Math.min(1, now.level * (0.6 + ((i * 37) % 9) / 10) + Math.random() * 0.15) : 0;
        bar.className = `capsule__bar is-${Math.min(4, Math.round(level * 4))}`;
      });
    }, 150);
    return;
  }
  const { ask, note } = model;
  dock.replaceChildren(...[
    h('div', { class: ['capsule', note && 'capsule--note', !ask && 'capsule--solo'] },
      ask
        ? h('button', { type: 'button', class: 'capsule__ask', 'aria-label': ask.name, data: { action: ask.action } },
          askIcon(), h('span', { class: 'capsule__label' }, ask.label))
        : null,
      h('button', {
        type: 'button', class: 'capsule__dot', 'aria-label': 'Start recording',
        data: { action: 'record-start', from: 'capsule', hold: 'capsule-record-options', landing: 'record' },
      }, h('span', { class: 'capsule__circle', 'aria-hidden': 'true' })),
      h('a', { class: 'capsule__options', href: '#/record' }, 'Recording options')),
  ].filter(Boolean));
}

let lastY = 0;
export function capsuleScrolled(dock) {
  const y = window.scrollY;
  if (Math.abs(y - lastY) < 12) return;
  dock.classList.toggle('is-compact', y > lastY && y > 80);
  lastY = y;
}
