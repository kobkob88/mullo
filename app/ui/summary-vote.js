import { h, userText } from './dom.js';
import { ctx } from './context.js';
import { mark, take, leaveThen } from './motion.js';
import { openLayer, closeLayer } from './back-layer.js';
import { announce } from './a11y.js';
import { REASONS, voteOf, castVote, explainVote, reportText } from '../domain/summary-votes.js';
import { knownPlan } from '../core/ai-plan.js';
import { mulloAccount } from '../core/account.js';
import { getSettings } from '../core/settings.js';
import { AUTO } from '../core/languages.js';
import { recordingSupported, startRecorder } from '../capture/recorder.js';
import { clearDraft } from './drafts.js';
import { APP_VERSION } from '../core/version.js';
import { inAndroidApp, inPhoneApp } from '../core/native.js';
import { relativeDay } from '../core/dates.js';
import { mulloServerOf } from '../core/connected-apps.js';
import { detailsNow, detailsText, platformOf, shrinkImage, sendReport } from '../domain/report.js';

const SVG = 'http://www.w3.org/2000/svg';
const THUMB = 'M7.5 10.5 11 3.6c1.4 0 2.5 1.2 2.2 2.6l-.7 3.3h5.6c1.5 0 2.6 1.4 2.2 2.9l-1.6 6.1c-.3 1-1.2 1.6-2.2 1.6H7.5Z';
const CUFF = 'M3 11.5c0-.6.4-1 1-1h3.5V20H4c-.6 0-1-.4-1-1Z';
function svg(children, { size = 22 } = {}) {
  const el = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: String(size), height: String(size), 'aria-hidden': 'true', focusable: 'false' })) el.setAttribute(k, v);
  el.append(...children);
  return el;
}
function shape(tag, attrs) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}
const line = { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
export function thumbIcon(down = false) {
  const g = shape('g', down ? { transform: 'rotate(180 12 12)' } : {});
  g.append(shape('path', { d: CUFF, ...line, class: 'vote-icon__fill' }), shape('path', { d: THUMB, ...line, class: 'vote-icon__fill' }));
  return svg([g]);
}
const micIcon = () => svg([
  shape('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3, ...line }),
  shape('path', { d: 'M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21', ...line }),
], { size: 20 });
const closeIcon = () => svg([shape('path', { d: 'M6 6l12 12M18 6 6 18', ...line, 'stroke-width': 2 })], { size: 20 });

export function voteRow(rec) {
  const v = voteOf(rec);
  const popped = take(`vote-pop-${rec.id}`);
  const thumb = (which, label) => {
    const on = v?.vote === which;
    return h('button', {
      type: 'button', class: ['vote-btn', on && 'is-on', on && popped && 'is-popping'], 'aria-label': label, 'aria-pressed': String(on),
      data: { action: 'vote-thumb', id: rec.id, vote: which },
    }, thumbIcon(which === 'down'));
  };
  const thanked = v?.vote === 'up';
  return h('div', { class: 'vote-row' },
    h('p', { class: 'vote-row__ask', 'aria-live': 'polite' }, thanked
      ? [h('span', {}, 'Thanks for the feedback'), h('span', { 'aria-hidden': 'true' }, ' · '),
        h('button', { type: 'button', class: 'vote-undo', data: { action: 'vote-undo', id: rec.id } }, 'Undo')]
      : 'How was this summary?'),
    h('div', { class: 'vote-row__thumbs', role: 'group', 'aria-label': 'Rate this summary' },
      thumb('up', 'Good summary'), thumb('down', 'Not a good summary')));
}

let openFor = null;
let picked = new Set();
let mic = null;
let shot = null;
let showDetails = false;
let sending = false;
export const voteSheetOpen = (id) => openFor === id;

function shut() {
  openFor = null;
  picked = new Set();
  shot = null;
  showDetails = false;
  sending = false;
  stopMic(true);
  ctx.refresh({ force: true });
}
export function closeVoteSheet() {
  if (!openFor) return;
  leaveThen('.vote-sheet, .vote-sheet-backdrop', () => { closeLayer(shut); shut(); });
}
function openSheet(rec) {
  openFor = rec.id;
  picked = new Set(voteOf(rec)?.reasons ?? []);
  mark('vote-sheet');
  openLayer(shut);
}

const micHere = () => Boolean(knownPlan(mulloAccount().user()?.id)?.dictate) && !globalThis.MulloRecorder && recordingSupported();

function reportDetailsFor(rec) {
  return detailsNow({
    version: APP_VERSION,
    platform: platformOf({ android: inAndroidApp(), phoneApp: inPhoneApp() }),
    userAgent: navigator.userAgent,
    hash: location.hash,
    plan: knownPlan(mulloAccount().user()?.id)?.plan ?? null,
    language: navigator.language,
    noteId: rec.id,
  });
}

export function wordsBox(rec, { placeholder, id = 'vote-text', draft = `vote-${rec.id}` }) {
  const listening = mic?.rec && !mic.busy && mic.box === id;
  return h('div', { class: ['vote-box', listening && 'is-listening'] },
    h('textarea', {
      id, name: 'text', rows: '3', dir: 'auto', maxlength: '1000', placeholder,
      data: { draft },
    }),
    micHere() ? h('button', {
      type: 'button', class: ['vote-mic', listening && 'is-on'], disabled: Boolean(mic?.busy) || Boolean(mic && mic.box !== id),
      'aria-label': listening ? 'Stop and write it in' : 'Speak instead', 'aria-pressed': String(Boolean(listening)),
      data: { action: 'vote-mic', id: rec.id, box: id },
    }, micIcon()) : null);
}

function sheetHead(title) {
  return h('div', { class: 'row vote-sheet__head' },
    h('div', { class: 'vote-sheet__heading' },
      h('h2', { class: 'vote-sheet__title', id: 'vote-sheet-title' }, title)),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', data: { action: 'vote-sheet-close' } }, closeIcon()));
}

function reportSheet(rec) {
  const signedIn = Boolean(mulloServerOf(ctx.config) && mulloAccount().user());
  return [
    sheetHead('What went wrong?'),
    rec.local_date ? h('p', { class: 'muted small vote-sheet__about' }, `About the note from ${relativeDay(rec.local_date)}`) : null,
    h('form', { class: 'stack vote-sheet__form', 'aria-labelledby': 'vote-sheet-title', data: { action: 'vote-send', id: rec.id } },
      h('div', { class: 'vote-chips', role: 'group', 'aria-label': 'What went wrong' },
        REASONS.map(([id, label]) => h('button', {
          type: 'button', class: ['vote-chip', picked.has(id) && 'is-on'], 'aria-pressed': String(picked.has(id)),
          data: { action: 'vote-reason', reason: id },
        }, label))),
      h('label', { class: 'vote-sheet__ask', for: 'vote-text' }, 'What happened?'),
      wordsBox(rec, { placeholder: 'Tell us what went wrong' }),
      signedIn ? (shot
        ? h('div', { class: 'row report-shot' },
          h('img', { src: shot.url, alt: 'Your screenshot', class: 'report-shot__img' }),
          h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'vote-shot-remove' } }, 'Remove'))
        : h('label', { class: 'btn btn--ghost report-shot__pick' }, 'Add a screenshot',
          h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', data: { action: 'vote-shot' } }))) : null,
      h('p', { class: 'muted small' }, 'We also send: Mullo version, device, screen, plan and recent errors. Never your notes. ',
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'vote-details' } }, showDetails ? 'Hide' : 'See what\'s sent')),
      showDetails ? userText('pre', detailsText(reportDetailsFor(rec)), { class: 'report-details' }) : null,
      h('button', { type: 'submit', class: 'btn btn--primary btn--wide', disabled: sending }, sending ? 'Sending…' : 'Send')),
    h('button', { type: 'button', class: 'btn btn--ghost btn--wide vote-sheet__again', data: { action: 'vote-again', id: rec.id } }, 'Summarise again instead'),
  ];
}

export function voteSheet(rec) {
  if (openFor !== rec.id) return null;
  const entering = take('vote-sheet');
  return [
    h('button', { type: 'button', class: ['vote-sheet-backdrop', entering && 'is-entering'], 'aria-label': 'Close', tabindex: '-1', data: { action: 'vote-sheet-close' } }),
    h('div', { class: ['vote-sheet', 'stack', entering && 'is-entering'], role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'vote-sheet-title' },
      h('div', { class: 'vote-sheet__grab', 'aria-hidden': 'true' }),
      reportSheet(rec)),
  ];
}

function stopMic(drop = false) {
  const m = mic;
  mic = null;
  if (m?.rec && drop) m.rec.stop().catch(() => {});
  return m;
}
async function dictate({ blob, durationMs }) {
  const s = getSettings();
  const form = new FormData();
  form.append('options', JSON.stringify({
    lang: s.listen && s.listen !== AUTO ? s.listen : null,
    vocabulary: (s.vocabulary ?? []).slice(0, 60),
    duration_ms: Math.round(durationMs),
    mime: blob.type || 'audio/webm',
  }));
  form.append('audio', blob, 'audio');
  const body = await mulloAccount().server(ctx.config.bridgeUrl, '/api/dictate', form);
  return String(body?.text ?? '').trim();
}

let hooks = {};
export function useVoteHooks(given) { hooks = given ?? {}; }

export const voteActions = {
  async 'vote-thumb'(el) {
    const rec = await hooks.recording?.(el.dataset.id);
    if (!rec) return;
    const v = castVote(rec, el.dataset.vote);
    if (v) mark(`vote-pop-${rec.id}`);
    if (v?.vote === 'down') openSheet(rec);
    else announce(v ? 'Marked good' : 'Rating cleared');
    ctx.refresh({ force: true });
  },
  async 'vote-undo'(el) {
    const rec = await hooks.recording?.(el.dataset.id);
    if (!rec || voteOf(rec)?.vote !== 'up') return;
    castVote(rec, 'up');
    announce('Rating cleared');
    ctx.refresh({ force: true });
  },
  'vote-reason'(el) {
    const id = el.dataset.reason;
    if (picked.has(id)) picked.delete(id); else picked.add(id);
    ctx.refresh({ force: true });
  },
  'vote-sheet-close'() {
    const recId = openFor;
    if (recId) hooks.recording?.(recId).then((rec) => { if (rec && picked.size) explainVote(rec, { reasons: [...picked] }); }).catch(() => {});
    closeVoteSheet();
  },
  async 'vote-send'(form) {
    const rec = await hooks.recording?.(form.dataset.id);
    if (!rec) return;
    const text = form.elements.text.value.replace(/\s+/g, ' ').trim();
    if (sending) return;
    const reasons = [...picked];
    explainVote(rec, { reasons, text });
    if (!reasons.length && !text && !shot) { closeVoteSheet(); return; }
    const server = mulloServerOf(ctx.config);
    if (server && mulloAccount().user()) {
      sending = true;
      ctx.refresh({ force: true });
      const res = await sendReport((url, path, body) => mulloAccount().server(url, path, body), server, {
        text: reportText(reasons, text), details: reportDetailsFor(rec), screenshot: shot?.b64 ?? null,
      });
      sending = false;
      if (!res.ok) {
        ctx.toast(res.offline ? 'You\'re offline. Your answer is saved; send it again when you\'re back online.' : res.error, { error: true });
        ctx.refresh({ force: true });
        return;
      }
    }
    clearDraft(`vote-${rec.id}`);
    ctx.toast('Thanks, it reached us');
    closeVoteSheet();
  },
  async 'vote-shot'(el) {
    const file = el.files?.[0];
    el.value = '';
    if (!file) return;
    try { shot = await shrinkImage(file); } catch (err) { ctx.toast(err.message, { error: true }); }
    ctx.refresh({ force: true });
  },
  'vote-shot-remove'() { shot = null; ctx.refresh({ force: true }); },
  'vote-details'() { showDetails = !showDetails; ctx.refresh({ force: true }); },
  async 'vote-again'(el) {
    const recId = el.dataset.id;
    const rec = await hooks.recording?.(recId);
    if (rec && picked.size) explainVote(rec, { reasons: [...picked] });
    leaveThen('.vote-sheet, .vote-sheet-backdrop', () => { closeLayer(shut); shut(); hooks.openSummariseAgain?.(recId); });
  },
  async 'vote-mic'(el) {
    if (mic?.busy) return;
    if (!mic) {
      try {
        mic = { rec: await startRecorder(), busy: false, box: el.dataset.box };
      } catch (err) {
        mic = null;
        ctx.toast(`Couldn't start the microphone: ${err?.message ?? err}`, { error: true });
      }
      ctx.refresh({ force: true });
      return;
    }
    const recorder = mic.rec;
    const boxId = mic.box;
    mic = { rec: null, busy: true, box: boxId };
    ctx.refresh({ force: true });
    try {
      const said = await dictate(await recorder.stop());
      const box = document.getElementById(boxId);
      if (said && box) {
        box.value = box.value.trim() ? `${box.value.trim()} ${said}` : said;
        box.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (!said) ctx.toast('Nothing was heard. Try again, a little closer.');
    } catch (err) {
      ctx.toast(String(err?.message ?? err), { error: true });
    }
    mic = null;
    ctx.refresh({ force: true });
  },
};

export function stopWordsMic(boxId) { if (mic?.box === boxId) { stopMic(true); } }

export const voteSheetState = () => ({ openFor, picked: [...picked] });
export function openVoteSheetForTest(rec) { openSheet(rec); }
