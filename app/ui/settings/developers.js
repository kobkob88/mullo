import { h } from '../dom.js';
import { ctx } from '../context.js';
import { ownTranscribeModels } from '../../domain/pipeline.js';
import { ownStt, ownKeys, transcriptKey, textKey, keepOwnAi, keepOwnStt, dropOwnAi, dropOwnStt, addOwnKey, canKeepStt, keyNote, clearKeyNote, transcribeModelView, PROVIDER_LABEL, PROVIDER_BILLER, STT_NEEDS_UPDATE, transcribesWith, picksTranscribeModel, speechEngineKey, mulloSignInHref } from '../../core/own-ai.js';
import { inAndroidApp, saveProKey, removeProKey, proKeyHint } from '../../core/native.js';
import { mulloAccount } from '../../core/account.js';
import { minutesLeft, backOnWords, questionsLine } from '../../core/ai-plan.js';
import { take } from '../motion.js';
import { answer, askAgain, subpage, busy, mulloServer } from '../settings/kit.js';
import { yourAiCard, apiKeysCard, hostOf, serverCard } from '../settings/connections.js';

export function developersSubtitle() {
  if (ctx.config?.ownServer) return `Your own server: ${hostOf(ctx.config.supabaseUrl)}`;
  const { think, stt } = mulloServer() ? ownKeys(ctx.config) : { think: null, stt: null };
  if (think && stt) return `Your own keys: ${PROVIDER_LABEL[stt.provider] ?? 'one'} for transcripts, ${PROVIDER_LABEL[think.provider] ?? 'one'} for thinking`;
  if (stt) return `Your transcription key: ${keyName(stt)}`;
  if (think) return think.job ? `Your thinking key: ${keyName(think)}` : `Your own ${keyName(think)}`;
  if (ctx.config?.aiPlan === 'pro') return `Mullo Pro key …${proKeyHint()}`;
  return 'Your own AI keys, MCP, API keys, your own server';
}
const keyName = (key) => `${PROVIDER_LABEL[key.provider] ?? 'AI'} key${key.hint ? ` …${key.hint}` : ''}`;

export function planUse(me) {
  if (me.minutesAllowed) {
    const left = minutesLeft(me);
    return [
      h('meter', { class: 'live__meter', min: '0', max: String(me.minutesAllowed), value: String(left), low: String(Math.round(me.minutesAllowed * 0.2)), 'aria-label': 'AI minutes left' }),
      h('p', { class: 'muted small' }, me.plan === 'trial'
        ? 'Free AI minutes, once. Summaries are included.'
        : `AI minutes this month; summaries are included. Back to ${me.minutesAllowed.toLocaleString('en-US')} ${backOnWords(me)}.`),
      questionsLine(me) ? h('p', { class: 'muted small' }, `${questionsLine(me)}. "Not in your notes" answers don't count.`) : null,
    ];
  }
  if (me.plan === 'none') return h('p', { class: 'muted small' }, 'Mullo AI isn\'t on this account. Get Mullo Pro, or wait for free minutes to open.');
  return null;
}

const KEY_FIELD = {
  type: 'text', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false',
  'data-1p-ignore': true, 'data-lpignore': 'true', 'data-bwignore': true, 'data-form-type': 'other',
};

const KEY_LOCKED = 'It\'s checked with its company, then locked so only Mullo\'s server can use it, and kept on this device. Mullo doesn\'t store it.';
const OPENAI_AUDIO = 'OpenAI doesn\'t use your Names and words list or translate. Its speaker-labelling model takes recordings up to 23 minutes; pick another model for longer ones.';
const NO_TRANSLATION = 'It doesn\'t translate: a transcript in another language than the one spoken needs Mullo\'s plan for that note.';
const STT_NEEDS = {
  soniox: 'A Soniox key must be a project key (it starts with snx_proj_) with Model listing, Files and Speech-to-text async.',
  elevenlabs: 'An ElevenLabs key needs the Speech to Text permission. Your Names and words list goes along as keyterms, which adds ElevenLabs\' keyterm surcharge to your bill.',
};
const DICTATE_ON_PLAN = 'Dictate always runs on Mullo\'s plan.';
let sttReplacing = false;
let alsoForTranscripts = false;

function sttForm(replacing, extra = null) {
  return h('form', { class: replacing ? 'stack' : 'card stack', data: { action: 'ai-stt-save' } },
    replacing ? null : h('h2', { class: 'card__title' }, 'Transcription key'),
    replacing
      ? h('p', { class: 'small' }, 'Paste the new key. The one you have stays until the new one is accepted, then it is replaced.')
      : h('p', { class: 'small' }, 'Have a Soniox, ElevenLabs, Gemini or OpenAI API key? It can write your transcripts: that company bills you, and they use no Mullo minutes. It writes transcripts only.'),
    extra,
    h('input', { id: 'own-stt-key', name: 'key', ...KEY_FIELD, placeholder: 'snx_proj_… (Soniox), sk_… (ElevenLabs), AIza… / AQ. (Gemini), sk-… (OpenAI)', 'aria-label': 'Your transcription API key' }),
    h('button', { type: 'submit', class: 'btn btn--primary' }, replacing ? 'Replace my key' : 'Use this key'),
    h('p', { class: 'muted small' }, STT_NEEDS.soniox),
    h('p', { class: 'muted small' }, STT_NEEDS.elevenlabs),
    replacing ? null : h('p', { class: 'muted small' }, `${DICTATE_ON_PLAN} ${KEY_LOCKED}`));
}

function unknownKeyCard(title, removeAction, extra = null) {
  return h('div', { class: 'card stack' }, title,
    h('p', { class: 'notice' }, 'A key is saved here, but Mullo can\'t tell what it is for on this phone any more.'),
    extra,
    h('p', { class: 'muted small' }, 'It is still sent to Mullo\'s server, which knows what it is. On this phone Mullo treats your notes as if they ran on your Mullo plan (the plan\'s limits and questions apply), and there is no model to pick. Remove it, then add your key again.'),
    h('button', { type: 'button', class: 'btn btn--primary', data: { action: removeAction } }, 'Remove this key'));
}

export function transcriptionKeyCard() {
  if (!mulloServer()) return null;
  const { think, stt } = ownKeys(ctx.config);
  const signedIn = Boolean(mulloAccount().user());
  const title = h('h2', { class: 'card__title' }, 'Transcription key');
  if (stt?.unknown) return unknownKeyCard(title, 'ai-stt-remove');
  if (stt) {
    const biller = PROVIDER_BILLER[stt.provider] ?? 'Its company';
    return h('div', { class: 'card stack' }, title,
      h('p', null, `${keyName(stt)} is ${signedIn ? 'in use' : 'saved'}. It writes your transcripts.`),
      signedIn ? null : signInForKey('Sign in to Mullo to keep using your key.'),
      h('p', { class: 'muted small' }, `${biller} bills you directly for them, and they use no Mullo minutes. Watch notes use it too. ${DICTATE_ON_PLAN}`),
      STT_NEEDS[stt.provider] ? h('p', { class: 'muted small' }, STT_NEEDS[stt.provider]) : null,
      speechEngineKey(stt.provider) ? h('p', { class: 'muted small' }, NO_TRANSLATION) : null,
      stt.provider === 'openai' ? h('p', { class: 'muted small' }, OPENAI_AUDIO) : null,
      signedIn ? transcribeModel(stt) : null,
      sttReplacing && signedIn ? sttForm(true) : null,
      h('div', { class: 'row' },
        signedIn && canKeepStt()
          ? h('button', { type: 'button', class: 'btn', 'aria-expanded': String(sttReplacing), data: { action: 'ai-stt-replace' } }, sttReplacing ? 'Keep this key' : 'Use a different key')
          : null,
        h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'ai-stt-remove' } }, 'Remove this key')));
  }
  const old = transcriptKey({ think, stt });
  const oldLine = old ? h('p', { class: 'small' }, `Your ${keyName(old)} below writes your transcripts for now. A key added here takes that over.`) : null;
  if (!canKeepStt()) return h('div', { class: 'card stack' }, title, oldLine, h('p', { class: 'notice' }, STT_NEEDS_UPDATE));
  if (!signedIn) {
    return h('div', { class: 'card stack' }, title,
      h('p', { class: 'small' }, 'A Soniox, ElevenLabs, Gemini or OpenAI key can write your transcripts: that company bills you, and they use no Mullo minutes.'),
      oldLine, signInForKey('Sign in to Mullo first, then add your key.'));
  }
  return sttForm(false, oldLine);
}

export function thinkingKeyCard() {
  if (!mulloServer()) return null;
  const { think: own, stt } = ownKeys(ctx.config);
  const signedIn = Boolean(mulloAccount().user());
  const title = h('h2', { class: 'card__title' }, 'Thinking key');
  const note = keyNote();
  const noteLine = note
    ? h('div', { class: 'notice notice--alert stack' }, h('p', null, note),
      h('button', { type: 'button', class: 'btn btn--small', data: { action: 'ai-key-note-close' } }, 'OK'))
    : null;
  if (own?.unknown) return unknownKeyCard(title, 'ai-own-remove', noteLine);
  if (own) {
    const both = !own.job && transcribesWith(own.provider);
    const writes = both && !stt ? 'It writes your summaries, tasks, answers and drafts, and your transcripts too.' : 'It writes your summaries, tasks, answers and drafts.';
    return h('div', { class: 'card stack' }, title,
      h('p', null, `${keyName(own)} is ${signedIn ? 'in use' : 'saved'}. ${writes}`),
      noteLine,
      signedIn ? null : signInForKey('Sign in to Mullo to keep using your key.'),
      both
        ? h('p', { class: 'small' }, stt
          ? 'This key was added before Mullo had two kinds of key. Your transcription key writes the transcripts now.'
          : 'This key was added before Mullo had two kinds of key, so it also writes your transcripts, until you add a transcription key above.')
        : null,
      h('p', { class: 'muted small' }, `${PROVIDER_BILLER[own.provider] ?? 'The AI company'} bills you directly, and no Mullo minutes are used for what it writes. Watch notes use it too.`),
      transcribesWith(own.provider) ? null
        : h('p', { class: 'notice' }, `Claude doesn't take audio, so transcripts use your ${stt ? 'transcription key' : 'Mullo plan'}. Titles, summaries, tasks and Ask run on Claude.`),
      own.job && !stt ? h('p', { class: 'muted small' }, 'Transcripts use your Mullo plan. To write them on a key of yours, add a transcription key above.') : null,
      both && !stt && own.provider === 'openai' ? h('p', { class: 'muted small' }, OPENAI_AUDIO) : null,
      signedIn && both && !stt ? transcribeModel(own) : null,
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'ai-own-remove' } }, 'Remove this key'));
  }
  const intro = h('p', { class: 'small' }, 'Have a Gemini or OpenAI API key? It can write your summaries, tasks, answers and drafts: that company bills you, and no Mullo minutes are used for them.');
  if (!signedIn) {
    return h('div', { class: 'card stack' }, title, intro, noteLine, signInForKey('Sign in to Mullo first, then add your key.'));
  }
  const also = !stt && canKeepStt();
  return h('form', { class: 'card stack', data: { action: 'ai-own-save' } }, title,
    intro,
    noteLine,
    h('input', { id: 'own-think-key', name: 'key', ...KEY_FIELD, placeholder: 'AIza… / AQ. (Gemini), sk-… (OpenAI)', 'aria-label': 'Your thinking API key' }),
    also
      ? h('label', { class: 'row format-tasks' },
        h('input', { type: 'checkbox', name: 'also', checked: alsoForTranscripts, data: { action: 'ai-own-also' } }),
        h('span', null, 'Also use this key for transcripts'))
      : null,
    h('button', { type: 'submit', class: 'btn btn--primary' }, 'Use this key'),
    h('p', { class: 'muted small' }, 'For Claude, use Connections instead of a key.'),
    h('p', { class: 'muted small' }, KEY_LOCKED));
}

let pickerOpen = false;
const MULLO_CHOICE = {
  openai: 'GPT-4o Transcribe Diarize: labels speakers, up to 23 minutes.',
  gemini: 'The models Mullo picks, by the recording\'s length.',
};
const RETRY_ASKS = 'If a transcription fails, Mullo asks before trying again.';
function transcribeModel(key) {
  return picksTranscribeModel(key.provider) ? transcribePicker(key) : fixedModel();
}
function fixedModel() {
  const asked = answer('own-transcribe-models', () => ownTranscribeModels());
  const { fixed } = transcribeModelView(asked.value);
  return h('div', { class: 'stack' },
    h('p', { class: 'small' }, fixed ? `Transcribes with: ${fixed.label}` : 'Transcribes with its company\'s own model.'),
    h('p', { class: 'muted small' }, `${fixed?.line ? `${fixed.line} ` : ''}There is no model to pick. ${RETRY_ASKS}`));
}
function transcribePicker(own) {
  const using = own.transcribe?.label ?? 'Mullo\'s choice';
  const toggle = h('button', {
    type: 'button', class: 'btn', 'aria-expanded': String(pickerOpen), data: { action: 'own-transcribe-toggle' },
  }, 'Pick your transcribe model');
  if (!pickerOpen) return h('div', { class: 'stack' }, h('p', { class: 'small' }, `Transcribes with: ${using}`), toggle);
  const asked = answer('own-transcribe-models', () => ownTranscribeModels());
  const current = own.transcribe?.id ?? '';
  const row = (id, label, line) => h('button', {
    type: 'button', class: ['set-row', 'set-choice', id === current && 'is-selected'],
    'aria-pressed': String(id === current), data: { action: 'own-transcribe-pick', id, label },
  },
  h('span', { class: 'set-row__text' }, h('span', { class: 'set-row__title' }, label), line ? h('span', { class: 'set-row__sub' }, line) : null),
  h('span', { class: 'set-choice__mark', 'aria-hidden': 'true' }, id === current ? '✓' : ''));
  return h('div', { class: 'stack' },
    h('p', { class: 'small' }, `Transcribes with: ${using}`),
    toggle,
    h('p', { class: 'muted small' }, `${PROVIDER_BILLER[own.provider]} bills you for whichever you pick. ${RETRY_ASKS}`),
    asked.error ? h('p', { class: 'notice notice--alert' }, asked.error.message) : null,
    !asked.done ? h('p', { class: 'muted small' }, 'Asking your key which models it can use…') : null,
    asked.value
      ? h('div', { class: 'set-list' },
        row('', 'Mullo\'s choice', MULLO_CHOICE[own.provider]),
        transcribeModelView(asked.value).models.map((m) => row(m.id, m.label, m.line)))
      : null);
}

export function aiIntro({ think = null, stt = null } = {}) {
  const tail = 'Recordings stay on this device; audio passes through to the AI and is not stored by Mullo.';
  const on = (key) => (key ? `${PROVIDER_LABEL[key.provider] ?? 'your own AI'}, with your key` : null);
  const transcripts = on(transcriptKey({ think, stt }));
  const text = on(textKey({ think }));
  const plan = 'Mullo’s AI through your Mullo plan';
  if (!transcripts && !text) return `Transcripts, titles, summaries, tasks and Ask run on Mullo’s AI. ${tail}`;
  if (transcripts && transcripts === text && !stt) return `Transcripts, titles, summaries, tasks and Ask run on ${text}. ${tail}`;
  return `Transcripts run on ${transcripts ?? plan}; titles, summaries, tasks and Ask on ${text ?? plan}. ${tail}`;
}

const sealOwnKey = ({ key, job }) => mulloAccount().server(mulloServer(), '/api/own-key', { key, job });

function signInForKey(text) {
  return h('div', { class: 'notice stack' },
    h('p', { class: 'small' }, text),
    h('a', { class: 'btn btn--primary', href: mulloSignInHref(ctx.config) }, 'Sign in to Mullo'));
}

function proKeyCard(pro) {
  if (!mulloAccount().user()) {
    return h('div', { class: 'card stack' },
      h('h2', { class: 'card__title' }, 'Mullo Pro key'),
      pro ? h('p', null, `Saved: key …${proKeyHint()}`) : null,
      signInForKey(pro ? 'Sign in to Mullo to keep using it: the key becomes part of your account.' : 'Sign in to Mullo first: a Mullo Pro key becomes part of your account.'),
      pro ? h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'ai-pro-remove' } }, 'Remove this key') : null);
  }
  return h('form', { class: 'card stack', data: { action: 'ai-pro-save' } },
    h('h2', { class: 'card__title' }, 'Mullo Pro key'),
    pro ? h('p', null, `In use: key …${proKeyHint()}`) : null,
    h('p', { class: 'muted small' }, 'Paste the key from your Mullo Pro welcome page: it becomes part of your Mullo account. It is encrypted on this phone.'),
    h('input', { name: 'key', ...KEY_FIELD, placeholder: 'echo_...', 'aria-label': 'Mullo Pro key' }),
    h('button', { type: 'submit', class: 'btn btn--primary' }, pro ? 'Use a different key' : 'Save key'),
    pro ? h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'ai-pro-remove' } }, 'Remove this key') : null);
}

export function developersPage() {
  const plan = ctx.config?.aiPlan;
  const own = Boolean(ctx.config?.ownServer);
  return subpage('Developers',
    h('p', { class: 'muted small' }, aiIntro(mulloServer() ? ownKeys(ctx.config) : {})),
    transcriptionKeyCard(),
    thinkingKeyCard(),
    own ? null : yourAiCard(),
    own ? null : apiKeysCard(),
    serverCard(),
    inAndroidApp() ? proKeyCard(plan === 'pro') : null);
}

export const actions = {
  'ai-pro-save'(form) {
    const key = form.elements.key.value.trim();
    if (!key) { ctx.toast('Paste your key first', { error: true }); return; }
    const problem = saveProKey(key);
    form.elements.key.value = '';
    if (problem) { ctx.toast(problem, { error: true }); return; }
    ctx.toast('Key saved - restarting Mullo');
    setTimeout(() => location.reload(), 600);
  },
  'ai-own-save'(form) {
    return busy(form, async () => {
      const key = form.elements.key.value;
      const also = form.elements.also?.checked === true && !ownStt(ctx.config);
      form.elements.key.value = '';
      const added = await addOwnKey({ key, job: 'think', alsoTranscribe: also, seal: sealOwnKey });
      const failed = added.transcribe?.added === false;
      ctx.toast(failed ? 'Your thinking key is in use, but not for transcripts - restarting Mullo'
        : added.transcribe?.added ? 'Your key is in use for both - restarting Mullo' : 'Your thinking key is in use - restarting Mullo', failed ? { error: true } : undefined);
      setTimeout(() => location.reload(), failed ? 1800 : 600);
    });
  },
  'ai-own-also'(el) { alsoForTranscripts = el.checked; },
  'ai-key-note-close'() { clearKeyNote(); ctx.refresh({ force: true }); },
  'ai-stt-save'(form) {
    return busy(form, async () => {
      const key = form.elements.key.value;
      form.elements.key.value = '';
      await addOwnKey({ key, job: 'transcribe', seal: sealOwnKey });
      sttReplacing = false;
      ctx.toast('Your transcription key is in use - restarting Mullo');
      setTimeout(() => location.reload(), 600);
    });
  },
  'ai-stt-replace'() { sttReplacing = !sttReplacing; ctx.refresh({ force: true }); },
  'ai-stt-remove'() {
    dropOwnStt();
    ctx.toast('Your transcription key is removed - restarting Mullo');
    setTimeout(() => location.reload(), 600);
  },
  'own-transcribe-toggle'() {
    pickerOpen = !pickerOpen;
    if (pickerOpen) askAgain('own-transcribe-models');
    ctx.refresh({ force: true });
  },
  async 'own-transcribe-pick'(el) {
    const own = transcriptKey(ownKeys(ctx.config));
    const id = el.dataset.id || null;
    if (!own || (own.transcribe?.id ?? null) === id) return;
    try {
      const body = await ownTranscribeModels(id);
      const transcribe = id ? { id, label: el.dataset.label } : null;
      const problem = own.job === 'transcribe'
        ? keepOwnStt({ sealed: body.sealed, provider: own.provider, hint: own.hint, job: 'transcribe', transcribe })
        : keepOwnAi({ sealed: body.sealed, provider: own.provider, hint: own.hint, transcribe, summary: own.summary });
      if (problem) throw new Error(problem);
      ctx.toast(`Transcribes with ${id ? el.dataset.label : 'Mullo\'s choice'} - restarting Mullo`);
      setTimeout(() => location.reload(), 600);
    } catch (err) {
      ctx.toast(err.message, { error: true });
    }
  },
  'ai-own-remove'() {
    dropOwnAi();
    clearKeyNote();
    ctx.toast('Your key is removed - restarting Mullo');
    setTimeout(() => location.reload(), 600);
  },
  'ai-pro-remove'() {
    removeProKey();
    ctx.toast('Key removed - restarting Mullo');
    setTimeout(() => location.reload(), 600);
  },
};
