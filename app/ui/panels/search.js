import { h, userText } from '../dom.js';
import { pageHeader, emptyState, sourceBadge, answerRows, aiNote } from '../components.js';
import { search } from '../../domain/search.js';
import { listRecordings } from '../../domain/recordings.js';
import { listFolders, UNTAGGED } from '../../domain/folders.js';
import { listActions } from '../../domain/actions.js';
import { listTranscripts } from '../../domain/transcripts.js';
import { canSeePrivate } from '../../core/auth.js';
import { canChat, getThread, newChat, TRANSCRIPT_ONLY_LEFT_OUT, canSaveNotes, savedNotes } from '../../domain/chat.js';
import { chatBubbles, sendMessage, saveAsNoteNow, isThinking, chatError, chatLimited, retryText, clearChatError, actions as chatActions } from '../chat-view.js';
import { knownPlan, questionsLine } from '../../core/ai-plan.js';
import { mulloAccount } from '../../core/account.js';
import { ctx } from '../context.js';
import { clearDraft } from '../drafts.js';
import { relativeDay } from '../../core/dates.js';
import { mascot } from '../mascot.js';
import { appMood } from '../mood.js';
import { feedItems } from '../../domain/mullo-ai-feed.js';
import { answersAllowed } from '../../domain/answers.js';
import { getSettings, updateSettings } from '../../core/settings.js';
import { morningView, actions as morningActions } from '../morning.js';
import { wrapupView, draftView, wrapupOn, actions as wrapupActions } from '../wrapup.js';
import { waitingView, actions as waitingActions } from '../waiting.js';

export const screen = 'search';

let query = '';
let resultsEl = null;
let timer = null;

const KIND_LABEL = { title: 'Title', summary: 'Summary', update: 'Update', section: 'Section', action: 'Action', transcript: 'Transcript' };

async function results() {
  if (!query.trim()) return emptyState('Search everything you captured', 'Names, places and decisions, in any language.');
  const [recordings, actions, transcripts] = await Promise.all([
    listRecordings(),
    listActions(),
    canSeePrivate('search') ? listTranscripts() : Promise.resolve([]),
  ]);
  const hits = search(query, { recordings, actions, transcripts });
  if (!hits.length) return emptyState('No matches', 'Try fewer words.');
  return h('div', { class: 'stack' }, hits.map((hit) =>
    h('a', { class: 'card search-hit', href: `#/rec/${hit.recording.id}` },
      h('div', { class: 'rec-card__top' },
        userText('span', hit.recording.title, { class: 'rec-card__title' }),
        sourceBadge(hit.recording.source)),
      h('span', { class: 'muted small' }, relativeDay(hit.recording.local_date)),
      hit.matches.map((m) => h('p', { class: 'search-hit__match' },
        h('span', { class: 'search-hit__kind' }, KIND_LABEL[m.kind]),
        userText('span', m.text))))));
}

export { isThinking };

export function openAsk() { clearChatError(); }

async function stage() {
  const { mood } = appMood(await listRecordings());
  return h('div', { class: 'mullo-stage mullo-stage--ask' }, mascot(isThinking() ? 'mulling' : mood, { size: 'live' }));
}

async function askView() {
  const thread = getThread();
  const recs = new Map((await listRecordings()).map((r) => [r.id, r]));
  const about = thread.focus ? recs.get(thread.focus) : null;
  const tagName = thread.tag === UNTAGGED ? 'your untagged notes'
    : thread.tag ? (await listFolders()).find((t) => t.id === thread.tag)?.label ?? 'a tag that is gone' : null;
  const msgs = thread.messages;
  const bubbles = chatBubbles(thread, recs, { notes: await savedNotes(thread) });
  const busy = isThinking();
  const askError = chatError();
  const questions = questionsLine(knownPlan(mulloAccount().user()?.id));
  return h('div', { class: 'stack chat' },
    thread.focus
      ? h('p', { class: 'chat__about small' }, 'About ',
        about ? h('a', { href: `#/rec/${about.id}` }, userText('span', about.title)) : h('span', { class: 'muted' }, 'a recording that is gone'))
      : tagName ? h('p', { class: 'chat__about small' }, 'About ', userText('bdi', tagName), thread.tag === UNTAGGED ? null : ' notes')
        : null,
    bubbles.length
      ? h('div', { class: 'chat__thread', role: 'log', 'aria-live': 'polite' }, bubbles)
      : h('p', { class: 'muted small' }, thread.focus
        ? 'Ask anything about this recording, or ask for an email, a message or a document from it. Only this recording is sent to the AI.'
        : 'Ask about your recordings, or ask for an email, a message or a document. Only the recordings that match (or your latest ones) are sent to the AI.'),
    !thread.focus && [...recs.values()].some((r) => r.transcript_only) && askError !== TRANSCRIPT_ONLY_LEFT_OUT
      ? h('p', { class: 'muted small' }, TRANSCRIPT_ONLY_LEFT_OUT) : null,
    askError ? h('p', { class: 'notice notice--alert' }, askError) : null,
    chatLimited() ? h('a', { class: 'btn', href: '#/settings/subscription' }, 'See plans') : null,
    h('form', { class: 'stack chat__form', data: { action: 'ask-submit' } },
      h('textarea', {
        name: 'question', rows: '2', dir: 'auto', value: retryText(), data: { draft: 'ask-question' },
        placeholder: msgs.length ? 'Ask a follow-up…' : thread.focus ? 'What did we agree on?' : 'What did I promise the supplier?',
        'aria-label': 'Message',
      }),
      h('div', { class: 'row' },
        h('button', { type: 'submit', class: 'btn btn--primary', disabled: busy }, busy ? 'Thinking…' : 'Send'),
        canSaveNotes() && !thread.focus ? h('button', { type: 'button', class: 'btn', disabled: busy, data: { action: 'ask-save-note' } }, 'Save as note') : null,
        msgs.length || thread.focus || thread.tag ? h('button', { type: 'button', class: 'btn btn--ghost', disabled: busy, data: { action: 'ask-new' } }, 'New chat') : null)),
    msgs.length ? h('p', { class: 'muted small' }, 'Answers come from the AI - open the source to check. This chat stays on this device.') : null,
    questions ? h('p', { class: 'muted small' }, questions) : null);
}

const ROW_TEXT = {
  waiting: (i) => (i.n === 1 ? '1 task may be answered' : `${i.n} tasks may be answered`),
  closed: (i) => (i.n === 1 ? 'Closed 1 task' : `Closed ${i.n} tasks`),
  question: (i) => (i.getting ? `Getting the answer: ${i.q}` : `Question waiting: ${i.q}`),
  answered: (i) => `Answered: ${i.q}`,
  repeat: (i) => `Repeat? ${i.label}`,
};
export function feedView(recordings, { allowed = answersAllowed() } = {}) {
  if (!allowed) return null;
  const items = feedItems(recordings, { dismissed: getSettings().mulloAiDismissed });
  if (!items.length) return null;
  return h('section', { class: 'stack ai-feed', 'aria-labelledby': 'ai-feed-title' },
    h('h2', { class: 'card__title', id: 'ai-feed-title' }, 'What Mullo AI did'),
    h('ul', { class: 'ai-feed__list' }, items.map((i) => h('li', { class: 'card ai-feed__item' },
      h('a', { class: 'ai-feed__link', href: `#/rec/${encodeURIComponent(i.recId)}` },
        userText('span', ROW_TEXT[i.kind](i), { class: 'ai-feed__what' }),
        i.kind === 'answered' ? answerRows(i.a, { cls: 'ai-feed__answer small', max: 4 }) : null,
        userText('span', i.title, { class: 'muted small' })),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Dismiss: ${ROW_TEXT[i.kind](i)}`, data: { action: 'ai-feed-dismiss', key: i.key } }, '×')))));
}

export async function render({ mode = 'search', morning = false, wrapup = false, draft = null, waiting = false } = {}) {
  if (mode === 'ask' && waiting && wrapupOn()) return h('div', null, await waitingView());
  if (mode === 'ask' && wrapup && wrapupOn()) return h('div', null, draft ? await draftView(draft) : await wrapupView());
  if (mode === 'ask') {
    const goodMorning = morning ? await morningView({ canAsk: canChat() }) : null;
    if (!canChat()) {
      return h('div', null, pageHeader('Mullo AI'), await stage(), goodMorning,
        h('div', { class: 'stack' },
          h('p', { class: 'muted' }, 'Mullo AI answers questions about your notes. It needs a plan with AI.'),
          h('a', { class: 'btn btn--primary', href: '#/settings/subscription' }, 'See plans'),
          h('a', { href: '#/search' }, 'Search your notes')),
        aiNote());
    }
    return h('div', null, pageHeader('Mullo AI'), await stage(), goodMorning, goodMorning ? null : feedView(await listRecordings()), await askView(), aiNote());
  }

  resultsEl = h('div', { class: 'search-results' }, await results());
  return h('div', null,
    pageHeader('Search'),
    await stage(),
    h('input', {
      type: 'search', class: 'search-input', value: query, dir: 'auto',
      placeholder: 'Search recordings…', 'aria-label': 'Search',
      data: { action: 'search-input' },
    }),
    resultsEl);
}

export const actions = {
  ...chatActions,
  ...morningActions,
  ...wrapupActions,
  ...waitingActions,

  async 'ask-submit'(form) {
    const field = form.elements.question;
    const text = field.value;
    field.value = '';
    clearDraft('ask-question');
    if (!(await sendMessage(text))) field.value = text;
  },

  async 'ask-save-note'(el) {
    const field = el.form?.elements.question;
    if (!field) return;
    const text = field.value;
    if (!text.trim()) { ctx.toast('Type something first'); return; }
    field.value = '';
    clearDraft('ask-question');
    if (!(await saveAsNoteNow(text))) field.value = text;
  },

  'ai-feed-dismiss'(el) {
    const kept = getSettings().mulloAiDismissed.filter((k) => k !== el.dataset.key);
    updateSettings({ mulloAiDismissed: [...kept, el.dataset.key].slice(-200) });
    ctx.refresh({ force: true });
  },

  'ask-new'() {
    if (isThinking()) return;
    newChat();
    clearChatError();
    ctx.refresh({ force: true });
  },

  'search-input'(el) {
    query = el.value;
    clearTimeout(timer);
    timer = setTimeout(async () => { resultsEl?.replaceChildren(await results()); }, 150);
  },
};
