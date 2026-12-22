import { layerGo } from '../back-layer.js';
import { h, options } from '../dom.js';
import { pageHeader, languageSelect } from '../components.js';
import { speechLang, languageLabel } from '../../core/languages.js';
import { getSettings, updateSettings, SAME } from '../../core/settings.js';
import { ctx } from '../context.js';
import { recordingSupported, startRecorder } from '../../capture/recorder.js';
import { startLiveTranscribe } from '../../capture/live-transcribe.js';
import { listRecordings } from '../../domain/recordings.js';
import { mascot } from '../mascot.js';
import { appMood } from '../mood.js';
import { saveTypedNote } from '../../domain/typed-note.js';
import { canTranscribe, trialCapHere, transcriptOnlyOn } from '../../domain/pipeline.js';
import { mulloAccount } from '../../core/account.js';
import { keyWaitsForSignIn, mulloSignInHref } from '../../core/own-ai.js';
import { knownPlan, minutesLeft, planLow, capWarning, minutesLeftWords } from '../../core/ai-plan.js';
import { claimCardState, ownKeyPays, noAiReason } from '../../domain/trial-offer.js';
import { claimCard } from './library.js';
import { saveRecording, checkSpace } from '../../domain/unstored.js';
import { armStopUpload, disarmStopUpload, takeStopUpload, upcomingNoteId } from '../../domain/stop-upload.js';
import { allFormats } from '../../domain/formats.js';
import { formatClock, timeOfDay } from '../../core/dates.js';
import { inAndroidApp, recordingInProgress, micAllowedOnPhone, canOpenAppSettings, openAppSettings } from '../../core/native.js';
import { clearDraft } from '../drafts.js';
import { emit } from '../../core/bus.js';

export const screen = 'record';
const LIVE_PREVIEW = false;

let session = null;
let state = 'idle';
let confirmDiscard = false;
let els = {};

export const isBusy = () => state !== 'idle';
export const isListening = () => state === 'recording';
export const liveNow = () => (session ? { state, elapsed: session.recorder.elapsed(), level: state === 'recording' ? session.recorder.level() : 0, cap: session.cap } : null);
const UNDO_MS = 3000;
let undoUntil = 0;
export const canUndo = () => Boolean(session) && Date.now() < undoUntil;

function prefs() {
  const s = getSettings();
  return { lang: s.listen, template: s.template, settings: s };
}

function settingsLine(s) {
  const out = s.transcript === SAME ? 'same as spoken' : languageLabel(s.transcript);
  const names = s.vocabulary.length ? ` · ${s.vocabulary.length} names & words` : '';
  return h('p', { class: 'muted small' },
    `Transcript: ${out}${names} · `,
    h('a', { href: '#/settings' }, 'Settings'));
}

export async function render() {
  const p = prefs();
  els = {};

  if (state !== 'idle' && session) return renderLive();

  const canRecord = recordingSupported();
  const { mood } = appMood(await listRecordings());
  return h('div', { class: 'record' },
    pageHeader('Record'),
    h('div', { class: 'mullo-stage' }, mascot(mood, { size: 'record' })),
    h('div', { class: 'card stack' },
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Language you speak'),
        languageSelect({ id: 'rec-lang', data: { action: 'record-pref', pref: 'listen' } }, p.lang)),
      settingsLine(p.settings),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Summarise as'),
        h('select', { id: 'rec-template', data: { action: 'record-pref', pref: 'template' } },
          options(allFormats().map((t) => [t.id, t.label]), p.template))),
      canRecord ? micLine() : null,
      canRecord
        ? h('button', { type: 'button', class: 'rec-button', data: { action: 'record-start' }, 'aria-label': 'Start recording' },
          h('span', { class: 'rec-button__dot', data: { landing: 'record' } }), 'Start recording')
        : h('p', { class: 'notice' }, 'This browser cannot record audio. You can still type a note below.'),
      canRecord ? minutesLine() : null,
      canRecord ? capLine() : null,
      canRecord ? noAiLine() : null));
}

let micRefused = false;
function micLine() {
  if (!inAndroidApp()) return null;
  const allowed = micAllowedOnPhone();
  if (allowed) { micRefused = false; return null; }
  if (micRefused) {
    return h('div', { class: 'notice stack' },
      h('p', null, 'Mullo needs the microphone to record. Allow it in Android\'s settings for Mullo (Permissions, Microphone).'),
      canOpenAppSettings()
        ? h('button', { type: 'button', class: 'btn', data: { action: 'record-mic-settings' } }, 'Open settings')
        : null);
  }
  return allowed === false ? h('p', { class: 'muted small' }, 'Android will ask to let Mullo use the microphone. It only listens while you record.') : null;
}

function noAiLine() {
  if (transcriptOnlyOn()) return h('p', { class: 'muted small' }, 'When you stop, this phone writes the transcript. Nothing goes to an AI.');
  if (canTranscribe()) return h('p', { class: 'muted small' }, 'When you stop, the transcript is written in the language above.');
  const user = mulloAccount()?.user?.() ?? null;
  const offer = claimCardState({ signedIn: Boolean(user), plan: user ? knownPlan(user.id) : null, ownKey: ownKeyPays(ctx.config) });
  const kept = 'The recording is kept here';
  return {
    'sign-in': () => h('p', { class: 'muted small' }, `${kept}. Sign in to Mullo to get its transcript, summary and tasks.`),
    claim: () => claimCard({ id: 'rec-claim-title', line: `${kept}, and transcribed once you claim them.` }),
    wait: () => claimCard({ id: 'rec-claim-title' }),
    plan: () => h('p', { class: 'muted small' }, `${kept}. Transcribing isn't available on this account right now.`),
  }[noAiReason({ signedIn: Boolean(user), offer })]();
}

function minutesLine() {
  if (keyWaitsForSignIn(ctx.config, Boolean(mulloAccount().user()))) {
    return h('a', { class: 'notice', href: mulloSignInHref(ctx.config) }, 'Sign in to Mullo to keep using your key');
  }
  const p = knownPlan(mulloAccount().user()?.id);
  const left = minutesLeft(p);
  if (left === null) return null;
  const words = minutesLeftWords(p);
  return h('a', { class: `minutes-left${planLow(p) ? ' is-low' : ''}`, href: '#/settings/subscription' },
    `${left.toLocaleString('en-US')} ${words}`);
}

function capLine() {
  const cap = trialCapHere();
  return cap ? h('p', { class: 'muted small' }, `Free trial: recordings up to ${cap / 60_000} min are transcribed`) : null;
}

function renderLive() {
  els.timer = h('span', { class: 'live__timer', role: 'timer' }, formatClock(session.recorder.elapsed()));
  els.meter = h('meter', { class: 'live__meter', min: '0', max: '1', value: '0', 'aria-label': 'Microphone level' });
  els.text = h('div', { class: 'live__text', dir: 'auto', 'aria-live': 'polite' });
  els.capNote = h('p', { class: 'muted small' });
  showCapNote(session.capState === 'over');
  els.previewNote = canTranscribe() ? h('p', { class: 'muted small' }, 'Live preview - the final transcript is written when you stop.') : null;
  const phoneBrowser = !inAndroidApp() && !session.recorder.native && globalThis.matchMedia?.('(pointer: coarse)').matches;
  const stayHint = phoneBrowser ? h('p', { class: 'muted small' }, 'Keep Mullo on screen while recording - the phone stops the microphone when you switch apps or lock it.') : null;
  els.discard = h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'record-discard' } },
    confirmDiscard ? 'Tap again to discard' : 'Discard');
  drawLive(session.lastUpdate ?? { segments: [], interim: '' });
  const face = { recording: 'listening', paused: 'idle', saving: 'mulling' }[state] ?? 'idle';
  return h('div', { class: 'record' },
    pageHeader(state === 'paused' ? 'Paused' : 'Recording'),
    h('div', { class: 'mullo-stage' }, mascot(face, { size: 'live' })),
    h('div', { class: 'card live' },
      h('div', { class: 'live__top' }, h('span', { class: ['live__dot', state === 'paused' && 'is-paused'] }), els.timer, els.meter),
      els.text,
      els.capNote,
      els.previewNote,
      stayHint,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', data: { action: 'record-pause' }, disabled: state === 'saving' },
          state === 'paused' ? 'Resume' : 'Pause'),
        h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'record-stop' }, disabled: state === 'saving' },
          state === 'saving' ? 'Saving…' : 'Stop & save'),
        els.discard)));
}

function drawLive({ segments, interim }) {
  if (!els.text) return;
  const last = segments.slice(-6).map((s) => h('p', null, s.text));
  els.text.replaceChildren(...last, interim ? h('p', { class: 'live__interim' }, interim) : '');
  if (!segments.length && !interim) {
    els.text.replaceChildren(h('p', { class: 'muted' }, session && !session.live
      ? 'Recording… (live preview is off - Mullo\'s AI writes the transcript when you stop)'
      : 'Listening…'));
  }
}

function showCapNote(over) {
  if (!els.capNote || !els.timer) return;
  const min = (session?.cap ?? 0) / 60_000;
  els.timer.classList.toggle('is-late', over);
  els.capNote.hidden = !over;
  els.capNote.textContent = over ? `Past ${min} min: not transcribed on the free trial` : '';
}

function tick() {
  if (!session || !els.timer) return;
  const elapsed = session.recorder.elapsed();
  els.timer.textContent = formatClock(elapsed);
  const warn = capWarning(elapsed, session.cap);
  if (warn !== session.capState) {
    session.capState = warn;
    const min = session.cap / 60_000;
    if (warn === 'soon') ctx.toast(`5 min left of what the free trial transcribes (${min} min). Mullo Pro does long meetings.`);
    if (warn === 'over') ctx.toast(`Past ${min} min: this recording won't be transcribed on the free trial.`, { error: true });
  }
  if (els.timer.classList.contains('is-late') !== (warn === 'over')) showCapNote(warn === 'over');
  els.meter.value = state === 'recording' ? session.recorder.level() : 0;
}

async function finish({ keep }) {
  const s = session;
  clearInterval(s.ticker);
  state = 'saving';
  ctx.refresh();
  const { blob, durationMs, pauses = null, upload = null, saved = () => {} } = await s.recorder.stop({ upload: keep, keep });
  disarmStopUpload();
  recordingInProgress(false);
  const segments = s.live?.stop() ?? [];
  session = null;
  if (!keep) {
    state = 'idle';
    ctx.toast('Recording discarded');
    ctx.refresh();
    return;
  }
  try {
    let res;
    try {
      res = await saveRecording({
        blob, durationMs, segments, language: s.lang, template: s.template,
        title: `Voice note · ${timeOfDay(new Date().toISOString())}`, pauses,
        id: s.noteId, stopUpload: takeStopUpload(upload, { language: s.lang }),
      }, { saved });
    } catch (err) {
      res = { ok: false, message: `This recording isn’t stored yet (${err?.message ?? err}).` };
    }
    state = 'idle';
    if (!res.ok) {
      ctx.toast(res.message, { error: true });
      ctx.go('#/library');
      return;
    }
    ctx.toast(res.ai ? 'Saved - transcribing it in the background' : 'Saved');
    if (location.hash === '#/record') ctx.go('#/library');
    else ctx.refresh({ force: true });
  } finally {
    state = 'idle';
  }
}

export const actions = {
  'record-mic-settings'() { openAppSettings(); },
  'record-pref'(el) {
    updateSettings({ [el.dataset.pref]: el.value });
  },

  async 'record-start'(el) {
    if (state !== 'idle') return;
    const fromCapsule = el?.dataset?.from === 'capsule';
    const p = prefs();
    let recorder;
    try {
      recorder = await startRecorder({ id: upcomingNoteId() });
    } catch (err) {
      if (err.name === 'NotAllowedError' && inAndroidApp()) {
        micRefused = true;
        if (fromCapsule && location.hash !== '#/record') ctx.go('#/record');
        else ctx.refresh({ force: true });
        return;
      }
      ctx.toast(err.name === 'NotAllowedError'
        ? 'Microphone permission was refused. Allow it in the browser settings to record.'
        : `Could not start the microphone: ${err.message}`, { error: true });
      return;
    }
    const micProblem = recordingInProgress(true);
    if (micProblem) ctx.toast(`Keep Mullo open while recording - the phone may stop the microphone when locked (${micProblem})`, { error: true });
    else checkSpace().then((low) => { if (low) ctx.toast(low, { error: true }); });
    session = { recorder, lang: p.lang, template: p.template, lastUpdate: null,
      cap: trialCapHere(), capState: 'none',
      noteId: armStopUpload({ language: p.lang, template: p.template }) };
    session.live = !LIVE_PREVIEW || !p.settings.livePreview || recorder.native ? null : startLiveTranscribe({
      lang: speechLang(p.lang),
      elapsed: recorder.elapsed,
      onUpdate: (u) => { if (session) { session.lastUpdate = u; drawLive(u); } },
    });
    session.ticker = setInterval(tick, 200);
    const mine = session;
    recorder.whenLost(() => {
      if (session !== mine || state === 'saving') return;
      ctx.toast('The phone stopped the microphone - the recording up to then is saved', { error: true });
      finish({ keep: true });
    });
    state = 'recording';
    confirmDiscard = false;
    undoUntil = fromCapsule ? Date.now() + UNDO_MS : 0;
    if (fromCapsule) setTimeout(() => ctx.refresh(), UNDO_MS + 50);
    ctx.refresh({ force: true });
  },

  async 'record-undo'() {
    if (!canUndo() || state === 'saving') return;
    undoUntil = 0;
    await finish({ keep: false });
  },

  'record-pause'() {
    if (!session) return;
    if (state === 'recording') { session.recorder.pause(); session.live?.pause(); state = 'paused'; }
    else if (state === 'paused') { session.recorder.resume(); session.live?.resume(); state = 'recording'; }
    ctx.refresh({ force: true });
  },

  async 'record-stop'() {
    if (session && state !== 'saving') await finish({ keep: true });
  },

  async 'record-discard'() {
    if (!session) return;
    if (!confirmDiscard) {
      confirmDiscard = true;
      if (els.discard) els.discard.textContent = 'Tap again to discard';
      return;
    }
    confirmDiscard = false;
    await finish({ keep: false });
  },

  async 'note-save'(form) {
    const field = form.querySelector('#note-text');
    const res = await saveTypedNote(field.value);
    if (!res.ok) { ctx.toast(res.error, { error: true }); return; }
    field.value = '';
    clearDraft('note-text');
    emit('note-typed');
    layerGo(`#/rec/${res.rec.id}`);
  },
};
