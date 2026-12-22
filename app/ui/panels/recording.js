import { findNote } from '../../domain/note-arrival.js';
import { h, userText, options } from '../dom.js';
import { pageHeader, sourceBadge, noteChip, summaryView, sectionsView, transcriptView, teachCard, speakerNamer, actionRow, emptyState, languageSelect, answerRows, aiNote } from '../components.js';
import { phraseChanges, newTeachings, teachEntry, lineFixes } from '../../domain/corrections.js';
import { applyProposal, dismissProposal, undoProposal, runEffects, effectsAllowed, MAX_TRIES, answerFiling, answerRelated, answerMaybe, followUpsOf, relatedOf, relatedRefs, learnFact, answerRepeat } from '../../domain/effects.js';
import { describeRepeat, timesOf } from '../../domain/repeat.js';
import { answerWaiting, dismissQuestion, answersAllowed } from '../../domain/answers.js';
import { askingFresh, askedQuestions } from '../../domain/mullo-ai-feed.js';
import { on } from '../../core/bus.js';
import { getSettings, addVocabulary, addMemory } from '../../core/settings.js';
import { ctx } from '../context.js';
import { getRecording, listRecordings, renameRecording, deleteRecording, nameSpeaker, speakerName, keepTranscriptFixes, addNoteUpdate, removeNoteUpdate, MAX_UPDATE_CHARS, fixNameInNote, cutNote, cutTasksToAsk, dismissNoteTagHint } from '../../domain/recordings.js';
import { announce } from '../a11y.js';
import { transcriptFor, saveTranscript, segmentsFromText } from '../../domain/transcripts.js';
import { callNote, placePauses } from '../../core/pauses.js';
import { actionsFor, addAction } from '../../domain/actions.js';
import { canTranscribe, aiEngineOn, ownTranscribeModels, ownSummaryModels, longHoldHere, longAskHere, ownTranscriber } from '../../domain/pipeline.js';
import { onPhoneSwitchOn } from '../../domain/engines/phone.js';
import { loadModels, pickerRows, isOpenAI, openaiAgreed, chosenModel } from '../../core/models.js';
import { mulloAccount } from '../../core/account.js';
import { TRIAL_LENGTH_CODE, knownPlan } from '../../core/ai-plan.js';
import { TOO_LARGE_CODE } from '../../core/transcribe-limits.js';
import { claimCardState, ownKeyPays, noAiReason } from '../../domain/trial-offer.js';
import { claimCard } from './library.js';
import { ownAi, ownKeys, textKey, picksTranscribeModel, picksSummaryModel, SUMMARY_DEFAULT_LABEL, OPENAI_TOO_LONG_CODE, OWN_KEY_RETRY_CODE, KEY_PROBLEM_CODES } from '../../core/own-ai.js';
import { isRunning, collectNow, retranscribeInBackground, summariseInBackground, stopWork, thisDevice, transcribeLongNote } from '../../domain/jobs.js';
import { allFormats, formatFor } from '../../domain/formats.js';
import { recordingAsText } from '../../domain/export.js';
import { audioUrl, audioInAccount, audioBlob } from '../../core/files.js';
import { shareText, copyText, inAndroidApp, inPhoneApp } from '../../core/native.js';
import { nameAudio, playerControls } from '../../core/save-audio.js';
import { canChat, askAbout, getThread, newChat } from '../../domain/chat.js';
import { askTeach, applyTeach, groupChanges, wordDiff, reportTeach } from '../../domain/teach.js';
import { votable, noteSummariseAgain, noteSummaryEdit } from '../../domain/summary-votes.js';
import { voteRow, voteSheet, voteActions, useVoteHooks, voteSheetOpen, closeVoteSheet, wordsBox, stopWordsMic } from '../summary-vote.js';
import { chatBubbles, sendMessage, isThinking, chatError, retryText, clearChatError } from '../chat-view.js';
import { clearDraft } from '../drafts.js';
import { rowState, hintFor, tagMenuFor } from './tasks.js';
import { tagHintChips } from '../components.js';
import { mark, take, shrinkInto, skipNext } from '../motion.js';
import { closedByDrag } from '../sheet-drag.js';
import { canSeePrivate, canWrite } from '../../core/auth.js';
import { formatDuration, formatClock, relativeDay, timeOfDay, formatTime } from '../../core/dates.js';
import { languageGroups, AUTO, englishName } from '../../core/languages.js';
import { backLink, previousHash } from '../router.js';
import { deletedNote, restoreDeleted } from '../../core/audit.js';
import { leaveBy } from '../../domain/onboarding.js';
import { openLayer, closeLayer, dropLayer, stepBack } from '../back-layer.js';
import { listFolders, taskGroups, movedPillWords, suggestNoteTag, tagHintsOn, UNTAGGED } from '../../domain/folders.js';
import { desktopTagsOn, tagNotes } from '../side-tags.js';
import { openTagSheet, tagSheet } from '../tag-sheet.js';
import { requestsFor, SEND_TO_CLAUDE, claudeWorking, claudeWhere } from '../../domain/agent.js';
import { noteClaudeGate, claudeSheet, sendToClaude, agentCards, agentTasks, agentSay, agentActions, requestStatus, answersOnCards, followUpBelow } from '../agent-cards.js';
import { visualView } from '../visual.js';
import { visualTabShown, visualStale } from '../../domain/visual.js';
import { shownVisual } from '../visual.js';
import { withoutReplyCards } from '../../domain/claude-question.js';
import { followEdits, editVisual, restoreOverrides } from '../../domain/visual-make.js';
const visualLooked = new Set();
let visualEditing = null;
import { shareFile, copyImage } from '../../core/native.js';
import { visualPng, visualPdf } from '../visual-image.js';
let visualSharing = null;
import { makeVisual, visualRunning, visualTester } from '../../domain/visual-make.js';

export const screen = 'recording';

const TABS = [['summary', 'Summary'], ['visual', 'Visual'], ['actions', 'Actions'], ['sections', 'Sections'], ['transcript', 'Transcript']];
const STATUS_SAY = { transcribing: 'Writing the transcript', processing: 'Summarising', ready: 'Note ready', failed: 'Something went wrong with this note' };
let tab = 'summary';
let shownId = null;
let confirmingDelete = false;
let sheet = null;
let editingTitle = false;
let audioParts = [];
let partIndex = 0;
const audioUrls = new Map();
const audioFetching = new Set();
const audioMissing = new Set();
const audioOffline = new Map();
function fetchAudioInBackground(ids) {
  const now = Date.now();
  const todo = ids.filter((id) => !audioFetching.has(id) && !audioMissing.has(id) && !(now - (audioOffline.get(id) ?? 0) < 60_000));
  if (!todo.length) return;
  for (const id of todo) audioFetching.add(id);
  (async () => {
    for (const id of todo) {
      try {
        if (!(await audioBlob(id))) audioMissing.add(id);
      } catch (err) {
        if (err.offline) audioOffline.set(id, Date.now());
        else audioMissing.add(id);
      } finally {
        audioFetching.delete(id);
      }
    }
    ctx.refresh();
  })();
}

function audioNote(ids) {
  if (!ids.length) return null;
  const say = (text) => h('p', { class: 'muted small' }, text);
  if (ids.some((id) => audioFetching.has(id))) return say('Getting the audio from your account…');
  if (ids.every((id) => audioMissing.has(id))) return say('The audio isn\'t in your account yet. The phone that recorded it uploads it when it\'s online.');
  return say('The audio is in your account. It downloads when you\'re online.');
}

let editingLine = null;
let teachOffers = [];
let summaryStale = false;
let chatOpen = false;
function shutChat() { chatOpen = false; ctx.refresh({ force: true }); }
let chatToEnd = false;
let sheetTab = 'ask';
let sheetTabs = [];
export const noteSheetTabs = () => sheetTabs;
let claudeTab = 'none';
let claudeSending = false;

const OPENING_QUIET_MS = 250;
let opening = null;
let standInTimer = null;
function standInSoon(ids, inReader) {
  if (inReader || standInTimer) return;
  standInTimer = setTimeout(() => {
    standInTimer = null;
    if (!ids.some((one) => location.hash === `#/rec/${one}`)) return;
    document.getElementById('view')?.replaceChildren(noteStandIn());
  }, OPENING_QUIET_MS);
}
function standInDone() { clearTimeout(standInTimer); standInTimer = null; }
let lookAgainAt = null;
export function lookAgain(id = shownId) { lookAgainAt = id ?? null; }
export function noteStandIn() {
  const bar = (kind) => h('span', { class: ['note-stand-in__bar', `note-stand-in__bar--${kind}`], 'aria-hidden': 'true' });
  return h('div', { class: 'note-stand-in', 'aria-busy': 'true' },
    h('h1', { class: 'visually-hidden' }, 'Your note'),
    bar('title'), bar('meta'), bar('line'), bar('line'), bar('short'));
}

function leaveDeleted(entry) {
  if (leaveBy({ to: '#/library', below: previousHash() }) === 'back') history.back();
  else location.replace('#/library');
  ctx.toast('That note was deleted.', { action: { label: 'Restore', name: 'note-restore-deleted', data: { entry: entry.id } } });
}

export async function render({ id: asked, inReader = false }) {
  const found = await findNote(asked, { onWait: () => standInSoon([asked], inReader) });
  const id = found?.id ?? asked;
  const opened = shownId !== id;
  if (opened) {
    if (teachView && teachView.id !== id) { endTeach(teachView); teachView = null; }
    if (!voteSheetOpen(id)) closeVoteSheet();
    moreRow = null; summarisePick = null;
    tab = 'summary'; confirmingDelete = false; sheet = null; editingTitle = false; shownId = id;
    editingLine = null; teachOffers = []; summaryStale = false; partIndex = 0; chatOpen = false; fixResult = null; cutting = null; askingLong = null;
  }
  const again = lookAgainAt !== null && (lookAgainAt === id || lookAgainAt === asked);
  if (again) lookAgainAt = null;
  if (found && (opened || again) && opening?.id !== id) {
    const done = collectNow(id, { onWait: () => standInSoon([asked, id], inReader) })
      .finally(() => { if (opening?.done === done) opening = null; });
    opening = { id, done };
  }
  if (opening?.id === id) await opening.done;
  standInDone();
  const rec = found ? await getRecording(id) : null;
  if (opened && rec?.transcript_only) tab = 'transcript';
  if (!rec) {
    const deleted = await deletedNote(asked) ?? (id !== asked ? await deletedNote(id) : null);
    if (deleted) {
      leaveDeleted(deleted);
      return h('div', { class: 'note-stand-in', 'aria-busy': 'true' }, h('h1', { class: 'visually-hidden' }, 'Memory'));
    }
    return emptyState('This note isn\'t here', 'It may still be on its way, or it was deleted.', h('a', { class: 'btn', href: '#/activity' }, 'Open Activity'));
  }

  const [transcript, items, tags, requests, all] = await Promise.all([transcriptFor(id), actionsFor(id), listFolders(), requestsFor(id), listRecordings()]);
  const requestTasks = await agentTasks(requests);
  const followUps = followUpsOf(all, id);
  const relatedBack = relatedOf(all, id);
  const ask = rec.effects?.maybe;
  const maybeOpen = ask?.state === 'waiting' ? (await actionsFor(ask.id)).find((a) => a.status === 'open' || a.status === 'in_progress')?.label ?? null : null;
  const alive = new Set(all.map((r) => r.id));
  const gone = (noteId) => !alive.has(noteId);
  const tag = tags.find((t) => t.id === rec.folder_id)?.label ?? null;
  const live = new Set(tags.map((t) => t.id));
  const labelOf = (key) => (key === UNTAGGED ? 'Untagged' : tags.find((t) => t.id === key)?.label ?? 'Untagged');
  const noteHint = desktopTagsOn() && tagHintsOn() ? suggestNoteTag(rec, tags, live) : null;
  const groups = taskGroups(items.filter((a) => a.status !== 'cancelled'), rec.folder_id, live, tags.map((t) => t.id))
    .map((g) => ({ ...g, label: labelOf(g.key) }));
  const segments = transcript?.segments ?? [];
  const privateOk = canSeePrivate('recording');
  const editable = canWrite('recordings');

  audioParts = [];
  let audioGone = false;
  const audioToFetch = [];
  const pieces = !privateOk ? []
    : rec.parts?.length ? rec.parts
      : rec.audio_file_id ? [{ audio_file_id: rec.audio_file_id, offset_ms: 0 }] : [];
  const keep = new Set(pieces.map((p) => p.audio_file_id));
  for (const [id, url] of audioUrls) if (!keep.has(id)) { URL.revokeObjectURL(url); audioUrls.delete(id); }
  if (privateOk) {
    for (const p of pieces) {
      if (!audioUrls.has(p.audio_file_id)) {
        const url = await audioUrl(p.audio_file_id);
        if (url) audioUrls.set(p.audio_file_id, url);
      }
      const url = audioUrls.get(p.audio_file_id);
      if (url) audioParts.push({ url, offset_ms: p.offset_ms ?? 0, fileId: p.audio_file_id });
    }
    audioGone = pieces.length > 0 && !audioParts.length;
    if (audioGone) {
      for (const p of pieces) if (await audioInAccount(p.audio_file_id)) audioToFetch.push(p.audio_file_id);
      fetchAudioInBackground(audioToFetch);
      if (audioToFetch.length) audioGone = false;
    }
  }
  if (partIndex >= audioParts.length) partIndex = 0;
  nameAudio(audioParts.map((p, i) => [p.url, { blob: () => audioBlob(p.fileId), title: rec.title, date: rec.local_date, part: i, parts: audioParts.length }]));
  const joined = rec.parts?.length > 1;

  const openCount = items.filter((a) => a.status === 'open' || a.status === 'in_progress').length;
  const shownTabs = TABS.filter(([value]) => (value !== 'sections' || rec.sections?.length)
    && (value !== 'visual' || visualTabShown(rec, { tester: visualTester() })));
  if (!shownTabs.some(([value]) => value === tab)) tab = 'summary';
  const tabs = h('div', { class: 'tabs', role: 'tablist' }, shownTabs.map(([value, label]) =>
    h('button', {
      type: 'button', role: 'tab', class: ['tab', tab === value && 'is-active'], id: `rec-tab-${value}`,
      'aria-selected': String(tab === value), 'aria-controls': 'rec-tab-panel', tabindex: tab === value ? null : '-1',
      data: { action: 'rec-tab', tab: value },
    }, label, value === 'actions' && openCount ? h('span', { class: 'tab__count' }, String(openCount)) : null,
    value === 'visual' ? h('span', { class: 'tab__beta' }, 'Beta') : null,
    tab === value ? h('span', { class: 'tab__bar', 'aria-hidden': 'true', data: { flip: 'rec-tab-bar', flipMode: 'slide' } }) : null)));

  const hasTranscript = segments.length > 0;
  if (audioParts.length) nowPlaying(rec);
  const only = Boolean(rec.transcript_only);
  const canRetranscribe = audioParts.length > 0 && !joined && editable && (canTranscribe() || (only && onPhoneSwitchOn()));
  const canResummarise = editable && hasTranscript && !only;
  const hasMore = !working(rec) && editable;
  if (working(rec) || (sheet === 'more' && !hasMore)) sheet = null;
  const chatHere = canChat() && !only && (Boolean(rec.summary?.blocks?.length) || (privateOk && hasTranscript));
  claudeTab = SEND_TO_CLAUDE && editable && canWrite('agent_requests') ? noteClaudeGate() : 'none';
  sheetTabs = [chatHere ? 'ask' : null, editable ? 'update' : null, claudeTab !== 'none' ? 'claude' : null].filter(Boolean);
  if (!sheetTabs.includes(sheetTab)) sheetTab = sheetTabs[0] ?? 'ask';
  const say = [agentSay(requests, { tasks: requestTasks }), STATUS_SAY[rec.status]].filter(Boolean).join('. ') || null;
  return h('div', { class: ['rec-detail', 'has-chat-bar'], data: { say } },
    h('div', { class: 'rec-detail__top' },
      inReader ? h('span', { 'aria-hidden': 'true' }) : backTo(),
      working(rec) ? null : h('div', { class: 'rec-detail__tools' },
        iconButton('share', 'Share', shareIcon()),
        hasMore ? iconButton('more', 'More', moreIcon()) : null)),
    sheet === 'share' ? shareSheet(rec, { privateOk, hasTranscript }) : null,
    sheet === 'more' ? moreSheet(rec, { canRetranscribe, canResummarise, editable }) : null,
    editable && editingTitle
      ? h('input', {
        id: 'rec-title', class: 'title-input', value: rec.title, dir: 'auto', 'aria-label': 'Title',
        data: { action: 'rec-rename', on: 'change', id: rec.id, stamp: rec.updated_at },
      })
      : editable
        ? h('h1', { class: 'rec-title' },
          userText('button', rec.title, { type: 'button', class: 'rec-title__edit', 'aria-label': `${rec.title}, rename`, data: { action: 'rec-title-edit' } }))
        : pageHeader(rec.title),
    h('div', { class: 'rec-detail__meta' },
      h('span', null, `${relativeDay(rec.local_date)} · ${timeOfDay(rec.recorded_at)}`),
      rec.duration_ms ? h('span', null, formatDuration(rec.duration_ms)) : null,
      rec.joined_count > 1 ? h('span', { class: 'chip' }, `Joined from ${rec.joined_count} notes`) : null,
      noteChip(rec),
      editable
        ? h('button', {
          type: 'button', class: ['chip', 'chip--tag', 'chip--tag-btn', !tag && 'is-empty'],
          'aria-label': tag ? `Tag: ${tag}, change` : null, 'aria-haspopup': 'dialog',
          data: { action: 'rec-tag', id: rec.id },
        }, userText('span', tag ?? 'Add tag'), h('span', { class: 'chip__caret', 'aria-hidden': 'true' }, '▾'))
        : tag ? userText('span', tag, { class: 'chip chip--tag' }) : null,
      groups.slice(1).map((g) => userText('span', movedPillWords(g.label, g.tasks.length), { class: 'chip chip--plum' })),
      editable && noteHint ? tagHintChips(rec, [{ id: noteHint, label: labelOf(noteHint) }], { note: true }) : null),
    working(rec)
      ? h('div', { class: 'notice notice--info notice--working' },
        h('p', null, rec.status === 'transcribing'
          ? rec.transcribe_job?.phone
            ? rec.work_device && rec.work_device !== thisDevice()
              ? 'Your phone is writing the transcript - this page fills in once it’s done there.'
              : 'This phone is writing the transcript in the background - this page fills in when it’s done. You can leave it.'
            : 'Mullo\'s AI is writing the transcript in the background - this page fills in when it’s done. You can leave it.'
          : 'Summarising in the background - this page fills in when it’s done.'),
        editable
          ? h('button', {
            type: 'button', class: 'btn btn--small notice__stop', data: { action: 'rec-stop', id: rec.id },
            'aria-label': rec.status === 'transcribing' ? 'Stop transcribing' : 'Stop summarising',
          }, 'Stop')
          : null)
      : null,
    rec.transcribe_error && !working(rec) ? transcribeErrorCard(rec) : null,
    rec.confirm_long && !working(rec) ? longAskCard(rec, editable) : null,
    rec.job_lost?.what === 'summary' && !working(rec)
      ? h('p', { class: 'notice' }, 'The summary didn’t finish. Tap ⋯ at the top, then “Summarise again”.')
      : null,
    rec.transcribe_wait && !working(rec) ? h('p', { class: 'notice' }, phoneWaitLine(rec.transcribe_wait, rec.language)) : null,
    rec.transcript_partial && !working(rec)
      ? (ownKeyRetries()
        ? h('div', { class: 'notice notice--alert stack' }, h('p', null, partialText(rec.transcript_partial, { own: true })), ownRetryRow(rec))
        : h('p', { class: 'notice notice--alert' }, partialText(rec.transcript_partial)))
      : null,
    callNote(rec.pauses) ? h('p', { class: 'muted small' }, `${callNote(rec.pauses)}: nothing was recorded during it.`) : null,
    rec.no_speech && !working(rec)
      ? h('p', { class: 'notice' }, 'No speech was heard in this recording, so it wasn’t sent to the AI. If you did speak, tap Re-transcribe.')
      : null,
    rec.flags?.includes('transliterated')
      ? h('p', { class: 'notice' }, 'This transcript looks like Hebrew written in Latin letters - the source app likely guessed the wrong language.')
      : null,
    !hasTranscript && audioParts.length && !working(rec) && !canTranscribe() && !only ? noAiNotice() : null,
    only && hasTranscript && !working(rec) ? transcriptOnlyCard(rec, editable) : null,
    audioParts.length ? h('audio', { class: 'player', controls: true, controlslist: playerControls(), preload: 'metadata', src: audioParts[partIndex].url }) : null,
    audioParts.length > 1
      ? h('div', { class: 'parts', role: 'group', 'aria-label': 'Play a part' },
        h('span', { class: 'muted small' }, 'Part'),
        audioParts.map((p, i) => h('button', {
          type: 'button', class: ['pill', i === partIndex && 'is-active'], 'aria-pressed': String(i === partIndex),
          data: { action: 'play-part', index: i },
        }, String(i + 1))))
      : null,
    audioGone ? h('p', { class: 'muted small' }, 'The audio is no longer on this phone - the words stay.') : null,
    audioNote(audioToFetch),
    tabs,
    h('div', { class: ['tab-panel', take('rec-tab-next') && 'enter-next', take('rec-tab-prev') && 'enter-prev'], role: 'tabpanel', id: 'rec-tab-panel', 'aria-labelledby': `rec-tab-${tab}` },renderTab(rec, segments, items, { privateOk, editable, transcript, requests, requestTasks, followUps, relatedBack, maybeOpen, gone, groups, tags, live })),
    chatOpen && sheetTabs.length ? chatSheet(rec) : null,
    editable ? voteSheet(rec) : null,
    inReader ? null : await tagSheet());
}

export function threadSheet(members) {
  const rec = members?.at(-1);
  if (!rec) { sheetTabs = []; return null; }
  const key = `thread:${rec.id}`;
  if (shownId !== key) { shownId = key; chatOpen = false; sheet = null; }
  claudeTab = 'none';
  sheetTabs = [canChat() && !rec.transcript_only ? 'ask' : null, canWrite('recordings') ? 'update' : null].filter(Boolean);
  if (!sheetTabs.includes(sheetTab)) sheetTab = sheetTabs[0] ?? 'ask';
  return chatOpen && sheetTabs.length ? chatSheet(rec) : null;
}

const CHAT_STARTERS = ['What did we agree on?', 'Write an email about this', 'Move these tasks to tomorrow'];

function chatSheet(rec) {
  const thread = getThread();
  const bubbles = chatBubbles(thread, new Map([[rec.id, rec]]), { sources: false, here: rec.id });
  const error = chatError();
  const busy = isThinking();
  const toEnd = chatToEnd;
  chatToEnd = false;
  const entering = take('chat-sheet');
  if (sheetTab === 'update') return updateSheet(rec, entering);
  if (sheetTab === 'claude') {
    return claudeSheet(rec, {
      entering, gate: claudeTab,
      head: h('div', { class: 'chat-sheet__head' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', data: { action: 'rec-chat-close' } }, chevronDownIcon()),
        sheetTabs.length > 1 ? sheetTabBar() : h('span', { class: 'chat-sheet__title' }, 'Send to Claude')),
    });
  }
  return [
    h('button', { type: 'button', class: ['chat-sheet-backdrop', entering && 'is-entering'], 'aria-label': 'Close the chat', data: { action: 'rec-chat-close' } }),
    h('div', {
      class: ['chat-sheet', !bubbles.length && 'ask-sheet', entering && 'is-entering'], role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Chat about this recording',
      data: { flip: 'rec-chat', flipMode: 'morph' },
    },
      h('div', { class: 'chat-sheet__head' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close the chat', data: { action: 'rec-chat-close' } }, chevronDownIcon()),
        sheetTabs.length > 1 ? sheetTabBar() : h('div', { class: 'chat-sheet__title' },
          h('span', { class: 'muted small' }, 'Ask, this note first'),
          userText('span', rec.title, { class: 'chat-sheet__rec' })),
        bubbles.length ? h('button', { type: 'button', class: 'btn btn--ghost btn--small', disabled: busy, data: { action: 'rec-chat-new', id: rec.id } }, 'New chat') : null),
      h('div', { class: 'chat-sheet__body stack' },
        bubbles.length
          ? h('div', { class: 'chat__thread', role: 'log', 'aria-live': 'polite' }, bubbles)
          : h('div', { class: 'chat-sheet__starters stack' },
            h('p', { class: 'muted small' }, 'Ask about this note, have Mullo write from it, or move and tick off its tasks. If the answer is in another note, Mullo looks there too.'),
            CHAT_STARTERS.map((text) => h('button', { type: 'button', class: 'pill chat-sheet__starter', data: { action: 'rec-chat-starter', id: rec.id, text } }, text))),
        error ? h('p', { class: 'notice notice--alert' }, error) : null,
        toEnd ? h('span', { class: 'chat-sheet__end', data: { scrollHere: '' } }) : null),
      chatBar(rec, { inSheet: true }),
      aiNote()),
  ];
}

function sheetTabBar() {
  const label = { ask: 'Ask', update: 'Add an update', claude: 'Send to Claude' };
  return h('div', { class: 'filters chat-sheet__tabs', role: 'tablist', 'aria-label': sheetTabs.includes('claude') ? 'Ask, add an update or send to Claude' : 'Ask or add an update' },
    sheetTabs.map((value) => h('button', {
      type: 'button', role: 'tab', class: ['pill', sheetTab === value && 'is-active'], 'aria-selected': String(sheetTab === value),
      data: { action: 'rec-sheet-tab', tab: value },
    }, label[value])));
}

function updateSheet(rec, entering) {
  return [
    h('button', { type: 'button', class: ['chat-sheet-backdrop', entering && 'is-entering'], 'aria-label': 'Close', data: { action: 'rec-chat-close' } }),
    h('div', {
      class: ['chat-sheet', 'ask-sheet', entering && 'is-entering'], role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Add an update',
      data: { flip: 'rec-chat', flipMode: 'morph' },
    },
      h('div', { class: 'chat-sheet__head' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', data: { action: 'rec-chat-close' } }, chevronDownIcon()),
        sheetTabs.length > 1 ? sheetTabBar() : h('span', { class: 'chat-sheet__title' }, 'Add an update')),
      h('div', { class: 'chat-sheet__body stack' },
        h('p', { class: 'muted small' }, 'A dated line under the summary, like a notebook. The summary itself stays as it is.'),
        h('form', { class: 'stack', data: { action: 'update-add', id: rec.id } },
          h('textarea', { name: 'text', rows: '3', dir: 'auto', maxlength: String(MAX_UPDATE_CHARS), placeholder: 'Add an update…', 'aria-label': 'New update', data: { draft: `update-${rec.id}` } }),
          h('button', { type: 'submit', class: 'btn btn--primary' }, 'Add')))),
  ];
}

function chatBar(rec, { inSheet = false } = {}) {
  const busy = isThinking();
  const thread = getThread();
  const earlier = thread.messages.length;
  return h('form', {
    class: inSheet ? 'chat-bar chat-bar--sheet' : 'chat-bar',
    data: { action: 'rec-chat', id: rec.id, flip: inSheet ? null : 'rec-chat' },
  },
    !inSheet && (earlier || busy)
      ? h('button', { type: 'button', class: 'chat-bar__open', 'aria-label': `Open the chat (${earlier} messages)`, data: { action: 'rec-chat-open' } }, chatIcon())
      : null,
    h('input', {
      name: 'message', class: 'chat-bar__field', dir: 'auto', autocomplete: 'off', enterkeyhint: 'send',
      value: retryText(), 'aria-label': 'Message to Mullo about this recording',
      placeholder: busy ? 'Thinking…' : inSheet && earlier ? 'Ask a follow-up…' : 'Ask, or tell Mullo what to do',
      data: { draft: `rec-chat-${rec.id}` },
    }),
    h('button', { type: 'submit', class: 'chat-bar__send', 'aria-label': 'Send', disabled: busy }, sendIcon()));
}

const sendIcon = () => icon([['path', { d: 'M12 19V5M5.5 11.5L12 5l6.5 6.5', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }]]);
const chevronDownIcon = () => icon([['path', { d: 'M6 9.5l6 6 6-6', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }]]);
const chatIcon = () => icon([['path', { d: 'M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V16.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5z', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linejoin': 'round', fill: 'none' }]]);

const SVG = 'http://www.w3.org/2000/svg';
function icon(shapes) {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '22', height: '22', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, v);
  for (const [tag, attrs] of shapes) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    svg.append(el);
  }
  return svg;
}
const shareIcon = () => icon([
  ['path', { d: 'M8.6 10.7l6.8-3.9M8.6 13.3l6.8 3.9', stroke: 'currentColor', 'stroke-width': 1.8, fill: 'none' }],
  ...[[6, 12], [18, 5.5], [18, 18.5]].map(([cx, cy]) => ['circle', { cx, cy, r: 2.6, fill: 'currentColor' }])]);
const moreIcon = () => icon([[5, 12], [12, 12], [19, 12]].map(([cx, cy]) => ['circle', { cx, cy, r: 2, fill: 'currentColor' }]));

function iconButton(which, label, svg) {
  const open = sheet === which;
  return h('button', {
    type: 'button', class: ['icon-btn', open && 'is-active'], 'aria-label': label, 'aria-expanded': String(open),
    data: { action: 'rec-sheet', sheet: which },
  }, svg);
}

let modelsReport = null;
let modelsAsked = false;
let keyModels = null;
let keyModelsAsked = false;
function modelSelect() {
  if (!aiEngineOn() || !mulloAccount().user()) return null;
  const key = ownAi(ctx.config);
  if (key && picksSummaryModel(key.provider)) {
    if (!keyModelsAsked) {
      keyModelsAsked = true;
      ownSummaryModels().then((r) => { keyModels = r.models; ctx.refresh({ force: true }); }, () => { keyModelsAsked = false; });
    }
    if (!keyModels?.length) return null;
    const usual = key.summary ? `Your pick (${key.summary.label})` : `Mullo's choice (${SUMMARY_DEFAULT_LABEL[key.provider]})`;
    return h('select', { id: 'rec-model', 'aria-label': 'AI model' },
      h('option', { value: '', selected: true }, usual),
      keyModels.filter((m) => m.id !== key.summary?.id).map((m) => h('option', { value: m.id }, m.label)));
  }
  if (!modelsAsked) {
    modelsAsked = true;
    loadModels(ctx.config.bridgeUrl).then((r) => { modelsReport = r; ctx.refresh({ force: true }); }, () => { modelsAsked = false; });
  }
  const agreed = openaiAgreed(mulloAccount().user()?.id);
  const rows = pickerRows(modelsReport, { ownGemini: key?.provider === 'gemini' }).filter((m) => m.allowed && (agreed || !isOpenAI(m.id)));
  if (rows.length < 2) return null;
  return h('select', { id: 'rec-model', 'aria-label': 'AI model', data: { usual: modelsReport?.using ?? '' } },
    rows.map((m) => h('option', { value: m.id, selected: m.current }, m.label)));
}

function noAiNotice() {
  const user = mulloAccount().user();
  const offer = claimCardState({ signedIn: Boolean(user), plan: user ? knownPlan(user.id) : null, ownKey: ownKeyPays(ctx.config) });
  return {
    'sign-in': () => h('p', { class: 'notice' }, 'Sign in to have Mullo transcribe this recording. ',
      h('a', { href: '#/settings/account' }, 'Sign in')),
    claim: () => claimCard({ id: 'note-claim-title', line: 'This recording is transcribed once you claim them.' }),
    plan: () => h('p', { class: 'notice' }, 'Transcribing isn’t available on this account right now. ',
      h('a', { href: '#/settings/subscription' }, 'Check your plan')),
  }[noAiReason({ signedIn: Boolean(user), offer })]();
}

function nowPlaying(rec) {
  if (!('mediaSession' in navigator) || typeof MediaMetadata !== 'function') return;
  const icon = (file, size) => ({ src: new URL(`icons/${file}`, document.baseURI).href, sizes: size, type: 'image/png' });
  navigator.mediaSession.metadata = new MediaMetadata({
    title: rec.title, artist: 'Mullo',
    artwork: [icon('icon-192.png', '192x192'), icon('icon-512.png', '512x512')],
  });
}

function writeInSelect(value) {
  const { common, all } = languageGroups([value]);
  const opt = ([code, label]) => h('option', { value: code, selected: code === value }, label);
  return h('select', { id: 'rec-write', 'aria-label': 'Write the summary in' },
    h('option', { value: '', selected: !value }, 'In the transcript’s language'),
    h('optgroup', { label: 'Common' }, common.filter(([c]) => c !== 'auto').map(opt)),
    h('optgroup', { label: 'All languages' }, all.map(opt)));
}

export const recordedOn = (source) => (source === 'watch' ? 'Recorded on the watch' : 'Recorded in the app');

let moreRow = null;
let summarisePick = null;
const ICONS = {
  again: [['path', { d: 'M20 12a8 8 0 1 1-2.6-5.9L20 8.5M20 3.5v5h-5', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }]],
  words: [['path', { d: 'M5 7V5h14v2M9.5 19h5M12 5v14', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }]],
  pen: [['path', { d: 'M12 20h8M16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4Z', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }]],
  trash: [['path', { d: 'M4 7h16M9 7V5h6v2M18 7l-1 13H7L6 7', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }]],
  chevron: [['path', { d: 'M9.5 6l6 6-6 6', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }]],
};
function listRow(which, glyph, title, sub, pane, { action = null, data = {}, danger = false, chevron = true } = {}) {
  const open = pane && moreRow === which;
  return [
    h('button', {
      type: 'button', class: ['more-row', danger && 'more-row--danger'], ...(pane ? { 'aria-expanded': String(Boolean(open)) } : {}),
      data: { action: action ?? 'rec-more-row', row: which, ...data },
    },
    h('span', { class: 'more-row__icon', 'aria-hidden': 'true' }, icon(ICONS[glyph])),
    h('span', { class: 'more-row__text' }, h('span', { class: 'more-row__title' }, title), sub ? h('span', { class: 'more-row__sub' }, sub) : null),
    pane && chevron ? h('span', { class: 'more-row__chev', 'aria-hidden': 'true' }, icon(ICONS.chevron)) : null),
    open ? h('div', { class: 'more-row__pane stack', data: { flip: `more-pane-${which}`, flipMode: 'size' } }, pane) : null,
  ];
}
const formatName = (id) => allFormats().find((t) => t.id === id)?.label ?? 'Notes';
const sameLanguage = 'Same as the recording';
function chipRow(label, list, current, action) {
  return h('div', { class: 'stack more-chips-wrap' },
    h('p', { class: 'more-chips__label' }, label),
    h('div', { class: 'more-chips', role: 'group', 'aria-label': label }, list.map(([value, text]) => h('button', {
      type: 'button', class: ['more-chip', value === current && 'is-on'], 'aria-pressed': String(value === current),
      data: { action, value },
    }, text))));
}
function summarisePane(rec) {
  if (summarisePick?.id !== rec.id) summarisePick = { id: rec.id, template: rec.template ?? 'general', write: rec.summary_language ?? '', other: false };
  const p = summarisePick;
  const languages = [['', sameLanguage], ['en', 'English']];
  if (p.write && p.write !== 'en') languages.push([p.write, englishName(p.write) ?? p.write]);
  languages.push(['other', 'Other…']);
  return [
    chipRow('Format', allFormats().map((t) => [t.id, t.label]), p.template, 'rec-pick-format'),
    chipRow('Language', languages, p.other ? 'other' : p.write, 'rec-pick-write'),
    p.other ? writeInSelect(p.write) : null,
    modelSelect(),
    h('button', { type: 'button', class: 'btn btn--primary btn--wide', data: { action: 'rec-reprocess', id: rec.id } }, 'Summarise again'),
  ];
}
function transcribePane(rec) {
  return [
    retranscribeRow(rec),
    rec.transcript_fixes?.length
      ? h('p', { class: 'muted small' }, `Your ${rec.transcript_fixes.length === 1 ? 'fix' : `${rec.transcript_fixes.length} fixes`} to the transcript will be kept.`)
      : null,
  ];
}

function moreSheet(rec, { canRetranscribe, canResummarise, editable }) {
  const canFix = editable && canWrite('transcripts') && canWrite('action_items');
  const fixHere = canFix && !teachHere();
  const tools = [
    canFix && teachHere() ? listRow('teach', 'pen', 'Teach Mullo', 'Fix a name, number or fact', teachPane(rec)) : null,
    canResummarise ? listRow('summarise', 'again', 'Summarise again',
      `${formatName(rec.template)} · ${rec.summary_language ? englishName(rec.summary_language) ?? rec.summary_language : 'same language'}`, summarisePane(rec)) : null,
    canRetranscribe ? listRow('transcribe', 'words', 'Transcribe again', rec.language && rec.language !== AUTO ? englishName(rec.language) ?? rec.language : 'The language spoken', transcribePane(rec)) : null,
    fixHere ? listRow('fix', 'pen', 'Fix a name', 'Whole words, no minutes used', fixNameGroup(rec)) : null,
  ].filter(Boolean);
  return h('div', { class: ['card', 'stack', 'sheet', 'more-sheet', take('rec-sheet') && 'is-entering'] },
    h('div', { class: 'more-sheet__head' },
      h('p', { class: 'more-sheet__title' }, 'This note'),
      h('p', { class: 'muted small' }, [recordedOn(rec.source), rec.duration_ms ? formatDuration(rec.duration_ms) : null].filter(Boolean).join(' · '))),
    tools.length ? h('div', { class: 'more-list' }, tools) : null,
    editable ? h('div', { class: 'more-list' }, listRow('delete', 'trash', 'Delete recording', null, deleteZone(rec), { danger: true, chevron: false })) : null);
}

let fixResult = null;
function fixNameGroup(rec) {
  const done = fixResult?.id === rec.id ? fixResult : null;
  const offer = done?.count && !done.taught && newTeachings([{ heard: done.heard, meant: done.meant }], getSettings().vocabulary).length
    && teachEntry(done.meant, done.heard).length <= 60;
  return h('div', { class: 'stack sheet__group' },
    h('p', { class: 'sheet__label', id: 'fix-name-title' }, 'Fix a name in this note'),
    h('form', { class: 'fix-name', 'aria-labelledby': 'fix-name-title', data: { action: 'rec-fix-name', id: rec.id, stamp: rec.updated_at } },
      h('label', { class: 'field fix-name__field' },
        h('span', { class: 'field__label' }, 'Wrong'),
        h('input', { id: 'fix-wrong', name: 'wrong', dir: 'auto', autocomplete: 'off', maxlength: '80', required: true, data: { draft: `fix-wrong-${rec.id}` } })),
      h('label', { class: 'field fix-name__field' },
        h('span', { class: 'field__label' }, 'Right'),
        h('input', { id: 'fix-right', name: 'right', dir: 'auto', autocomplete: 'off', maxlength: '80', required: true, data: { draft: `fix-right-${rec.id}` } })),
      h('button', { type: 'submit', class: 'btn fix-name__go' }, 'Fix it')),
    h('div', { class: 'fix-name__result' },
      done
        ? h('p', { class: 'small' }, done.count
          ? `Fixed in ${done.count} ${done.count === 1 ? 'place' : 'places'}. Undo from Activity.`
          : h('span', null, '“', userText('bdi', done.heard), '” is not in this note. Check the spelling.'))
        : h('p', { class: 'muted small' }, 'Whole words only. Re-transcribe keeps it. No minutes used.'),
      offer
        ? h('div', { class: 'row' },
          h('span', { class: 'small' }, 'Fix it in new notes too?'),
          h('button', { type: 'button', class: 'btn btn--small', data: { action: 'rec-fix-teach', id: rec.id } }, 'Add to Names & words'))
        : null));
}

const teachHere = () => Boolean(knownPlan(mulloAccount().user()?.id)?.teach);
let teachView = null;

const teachPlatform = () => (document.documentElement?.dataset?.shell === 'windows' ? 'windows' : inAndroidApp() ? 'android' : inPhoneApp() ? 'ios' : 'browser');
function endTeach(v) {
  if (!v || v.reported || v.done || v.busy) return;
  const p = v.preview;
  const outcome = p?.question ? 'question' : p && !p.local && !p.changes?.length ? 'nothing' : p ? 'closed' : v.failed ? 'failed' : null;
  if (!outcome) return;
  v.reported = true;
  reportTeach({ outcome, preview: p, rounds: v.turns?.length ?? 0, waits: v.waits ?? [], text: v.first ?? '', platform: teachPlatform() });
}
const TEACH_WHERE = { title: 'Title', summary: 'Summary', section_title: 'Section', section_summary: 'Section', task: 'Task', task_status: 'Task', line: 'Transcript', speaker: 'Speaker' };
const STATUS_WORD = { open: 'to do', done: 'done', cancelled: 'cancelled' };
const TEACH_WHY = { number: 'has a number you didn’t say', misquoted: 'didn’t match the note’s words' };

function teachChange(c, ticked, { where = null } = {}) {
  const words = (s) => (c.kind === 'task_status' ? STATUS_WORD[s] ?? s : s);
  const parts = c.kind === 'task_status'
    ? [{ text: `${words(c.before)} `, op: 'del' }, { text: words(c.after), op: 'ins' }]
    : wordDiff(c.before, c.after);
  return h('label', { class: 'teach-change' },
    h('input', { type: 'checkbox', checked: ticked.has(c.ref), 'aria-label': c.after, data: { action: 'rec-teach-tick', ref: c.ref } }),
    h('span', { class: 'teach-change__text', dir: 'auto' },
      where ? h('span', { class: 'teach-change__where muted small' }, where) : null,
      c.kind === 'task_status' && c.task ? h('span', { class: 'muted' }, userText('bdi', c.task), ': ') : null,
      parts.map((x) => (x.op === 'del' ? [h('del', { class: 'teach-change__before' }, x.text.trimEnd()), ' ']
        : x.op === 'ins' ? h('ins', { class: 'teach-change__after' }, x.text) : x.text))));
}

const PLACE_ONE = { Title: 'Title', Summary: 'Summary', Sections: 'Section', Tasks: 'Task', Speakers: 'Speaker', Transcript: 'Transcript' };
function teachGroupView(g, v) {
  const n = g.changes.length;
  if (!g.swap && n === 1) return teachChange(g.changes[0], v.ticked, { where: PLACE_ONE[g.name] ?? g.name });
  const all = g.changes.every((c) => v.ticked.has(c.ref));
  const open = v.open?.has(g.name);
  const unit = g.swap ? 'places' : g.name === 'Transcript' ? 'lines' : 'changes';
  const where = g.swap ? `${n} ${unit}: ${g.places.map(([place, k]) => `${place} ${k}`).join(', ')}` : `${n} ${unit}`;
  return h('div', { class: 'teach-group', role: 'group', 'aria-label': g.swap ? `${g.swap.from} to ${g.swap.to}` : g.name },
    h('div', { class: 'teach-group__head' },
      h('label', { class: 'teach-group__pick' },
        h('input', { type: 'checkbox', checked: all, data: { action: 'rec-teach-tick-group', group: g.name } }),
        h('span', { class: 'teach-group__name', dir: 'auto' }, g.swap
          ? [h('del', { class: 'teach-change__before' }, userText('bdi', g.swap.from)), ' ', h('ins', { class: 'teach-change__after' }, userText('bdi', g.swap.to))]
          : g.name),
        h('span', { class: 'muted small' }, where)),
      h('button', { type: 'button', class: 'teach-group__more', 'aria-expanded': String(Boolean(open)), data: { action: 'rec-teach-open', group: g.name } }, open ? 'Hide' : 'Show')),
    open ? h('div', { class: 'teach-group__list' }, g.changes.map((c) => teachChange(c, v.ticked))) : null);
}

export function teachPreview(rec, v) {
  const p = v.preview;
  if (p.question) return h('p', { class: 'notice', role: 'status' }, userText('span', p.question));
  if (p.local) {
    return h('div', { class: 'stack' },
      h('p', { class: 'small' }, 'Swap “', userText('bdi', p.local.heard), '” for “', userText('bdi', p.local.meant), `” in ${p.local.count} ${p.local.count === 1 ? 'place' : 'places'}. Done on this phone, free.`),
      h('button', { type: 'button', class: 'btn', data: { action: 'rec-teach-apply', id: rec.id } }, 'Apply'));
  }
  const n = p.changes.filter((c) => v.ticked.has(c.ref)).length;
  return h('div', { class: 'stack' },
    p.understood ? userText('p', p.understood, { class: 'small' }) : null,
    p.changes.length
      ? h('div', { class: 'stack teach-changes', role: 'group', 'aria-label': 'Changes to apply' }, ...groupChanges(p.changes).map((g) => teachGroupView(g, v)))
      : h('p', { class: 'muted small' }, 'Nothing to change was found. Say it another way below.'),
    p.dropped ? h('p', { class: 'muted small' }, `${p.dropped} ${p.dropped === 1 ? 'change was' : 'changes were'} left out:`) : null,
    ...(p.left ?? []).map((l) => h('div', { class: 'teach-change teach-change--left' },
      h('span', { class: 'teach-change__text' },
        h('span', { class: 'teach-change__where muted small' }, `${TEACH_WHERE[l.kind] ?? ''} · ${TEACH_WHY[l.why] ?? 'couldn’t be checked'}`),
        h('del', { class: 'teach-change__before' }, userText('span', l.before)),
        userText('span', l.after, { class: 'teach-change__after muted' })))),
    p.changes.length
      ? h('button', { type: 'button', class: 'btn', disabled: !n, data: { action: 'rec-teach-apply', id: rec.id } }, n === 1 ? 'Apply 1 change' : `Apply ${n} changes`)
      : null);
}

const TEACH_BOX = 'teach-text';
function teachPane(rec) {
  const v = teachView?.id === rec.id ? teachView : null;
  if (v?.done) {
    const offers = (v.done.lessons ?? []).filter((l) => !v.taught.has(l.text));
    return [
      h('p', { class: 'small', role: 'status' }, `Applied ${v.done.count} ${v.done.count === 1 ? 'change' : 'changes'}. Undo from Activity.`),
      ...offers.map((l) => h('div', { class: 'row' },
        h('span', { class: 'small' }, 'Remember for next time? ', userText('bdi', l.text)),
        h('button', { type: 'button', class: 'btn btn--small', data: { action: 'rec-teach-remember', text: l.text, kind: l.kind } },
          l.kind === 'term' ? 'Add to Names & words' : 'Add to Memory'))),
      h('button', { type: 'button', class: 'btn btn--primary btn--wide', data: { action: 'rec-teach-done' } }, 'Done'),
    ];
  }
  const followUp = Boolean(v?.preview);
  return [
    v?.preview ? h('div', { class: 'stack teach-in-sheet' }, teachPreview(rec, v)) : null,
    h('form', { class: 'stack', 'aria-label': 'Teach Mullo', data: { action: 'rec-teach', id: rec.id } },
      followUp ? h('label', { class: 'more-chips__label', for: TEACH_BOX }, 'Not quite? Say what you meant') : null,
      wordsBox(rec, { id: TEACH_BOX, draft: `teach-${rec.id}`, placeholder: followUp ? 'Say it another way' : '“Sam, not Pam” · “It’s 8 boxes, not 6”' }),
      followUp ? null : h('p', { class: 'muted small' }, 'Mullo fixes this note and remembers it next time.'),
      h('button', { type: 'submit', class: ['btn', followUp ? 'btn--ghost' : 'btn--primary', 'btn--wide'], disabled: Boolean(v?.busy) }, v?.busy ? 'Thinking…' : followUp ? 'Ask again' : 'Fix it')),
  ];
}
function foldTeach() {
  stopWordsMic(TEACH_BOX);
  endTeach(teachView);
  teachView = null;
}

function shareSheet(rec, { privateOk, hasTranscript }) {
  return h('div', { class: ['card', 'stack', 'sheet', take('rec-sheet') && 'is-entering'] },
    privateOk && hasTranscript
      ? h('label', { class: 'row format-tasks' },
        h('input', { type: 'checkbox', id: 'share-transcript', checked: true }),
        h('span', null, 'With the transcript'))
      : null,
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn', data: { action: 'rec-share', id: rec.id } }, 'Share'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'rec-copy', id: rec.id } }, 'Copy')));
}

async function shareableText(id) {
  const rec = await getRecording(id);
  if (!rec) return null;
  const [t, actions] = await Promise.all([transcriptFor(id), actionsFor(id)]);
  const withTranscript = canSeePrivate('recording') && Boolean(document.getElementById('share-transcript')?.checked);
  const asText = (withT) => recordingAsText(rec, {
    segments: t?.segments ?? [], actions, withTranscript: withT,
    nameOf: (l) => speakerName(rec, l), when: `${rec.local_date} ${timeOfDay(rec.recorded_at)}`,
  });
  return { title: rec.title, text: asText(withTranscript), caption: asText(false) };
}

function withoutTaskBlock(rec, items) {
  if (!rec.summary?.blocks?.length) return rec.summary;
  const heading = formatFor(rec.template).blocks.find((b) => b.kind === 'actions')?.heading;
  const labels = new Set(items.map((a) => a.label));
  const isTasks = (b) => b.heading === heading || (b.items.length > 0 && b.items.every((i) => labels.has(i)));
  return { ...rec.summary, blocks: rec.summary.blocks.filter((b) => !isTasks(b)) };
}

const skipWords = (every) => (every === 'week' ? 'Skip this week' : 'Skip this one');
function effectsMarked(p, t) {
  const how = (p.undo?.tasks ?? []).filter((u) => u.id === t.id).at(-1);
  if (p.status !== 'cancelled') return '✓ Done';
  if (how?.next) return '✓ Skipped';
  return how?.end ? '✓ Series ended' : '✓ Cancelled';
}
function effectsTask(rec, p, t) {
  const cancelled = p.status === 'cancelled';
  const marked = (p.closed ?? []).includes(t.id);
  const data = { id: rec.id, proposal: p.id, task: t.id };
  return h('li', { class: 'chat__change effects-task' },
    h('div', { class: 'chat__change-text' },
      userText('span', t.label, { class: 'chat__change-label' }),
      h('span', { class: 'muted small' }, [t.note_title, t.note_date ? relativeDay(t.note_date) : null, cancelled && t.repeats ? describeRepeat({ every: t.repeats }) : null].filter(Boolean).join(' · '))),
    p.state !== 'waiting' ? null
      : marked ? h('span', { class: 'chat__change-done small' }, effectsMarked(p, t))
        : cancelled && t.repeats
          ? h('div', { class: 'row effects-task__choices' },
            h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'rec-effects-done', ...data } }, skipWords(t.repeats)),
            h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'rec-effects-end', ...data } }, 'End the series'))
          : h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'rec-effects-done', ...data } },
            cancelled ? 'Mark cancelled' : 'Mark done'));
}
function effectsHeading(p, n) {
  if (p.state === 'closed_auto') return n === 1 ? 'Mullo closed this task' : `Mullo closed these ${n} tasks`;
  if (p.why === 'several') return 'Could fit more than one task';
  if (p.why === 'old') return n === 1 ? 'Is this the delivery an older task waits for?' : 'Is this the delivery these older tasks wait for?';
  if (p.sure === false) return n === 1 ? 'May relate to an earlier task' : `May relate to ${n} earlier tasks`;
  return n === 1 ? 'This answers an earlier task' : `This answers ${n} earlier tasks`;
}
const EFFECTS_OPEN_MAX = 3;
const effectsOpen = new Set();

const dayOf = (d) => (d ? ` · ${relativeDay(d)}` : '');

const MEMORY_OP = { add: 'Added', change: 'Changed', remove: 'Removed' };
function memoryItem(rec, x, editable) {
  const op = x.op ?? 'add';
  const applied = x.state === 'added';
  const answer = (value, label, ghost = false) => h('button', {
    type: 'button', class: ['btn', 'btn--small', ghost && 'btn--ghost'], data: { action: 'rec-learn', id: rec.id, fact: x.id, answer: value },
  }, label);
  const words = op === 'add'
    ? h('p', null, userText('bdi', x.text ?? x.fact))
    : h('p', null, x.before ? userText('del', x.before, { class: 'memory-was' }) : null,
      op === 'change' ? [h('br'), userText('bdi', x.text ?? x.fact)] : null);
  return h('div', { class: 'stack effects-proposal' },
    h('p', { class: 'small memory-op' }, applied ? MEMORY_OP[op] : x.suggest ? 'Suggested change to your line' : `${MEMORY_OP[op]}?`),
    words,
    x.said ? h('p', { class: 'muted small' }, x.by === 'claude' ? 'From Claude’s answer: “' : 'You said: “', userText('bdi', x.said), '”') : null,
    x.full ? h('p', { class: 'muted small' }, 'Memory is full: take a line out in Settings, Memory, then Keep.') : null,
    editable ? h('div', { class: 'row' }, applied
      ? [answer('undo', 'Undo', true), h('a', { class: 'btn btn--ghost btn--small', href: '#/settings/memory' }, 'Open Memory')]
      : x.suggest ? [answer('keep', 'Change it'), answer('no', 'Leave it', true)]
        : [answer('keep', 'Keep'), answer('no', 'No', true)]) : null);
}
export function learnedCard(rec, { editable = true } = {}) {
  const shown = (rec?.effects?.learned ?? []).filter((x) => x.state === 'waiting' || (x.state === 'added' && !x.undone));
  if (!shown.length) return null;
  const updated = shown.some((x) => x.state === 'added');
  return h('section', { class: 'card stack effects-card', 'aria-label': 'Memory' },
    h('h3', { class: 'summary__heading' }, updated ? 'Memory updated ' : 'For your Memory ', h('span', { class: 'chip' }, 'Beta')),
    shown.map((x) => memoryItem(rec, x, editable)));
}
const repeatDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
export function repeatsCard(rec, tasks = [], { editable = true } = {}) {
  const shown = (rec?.effects?.repeats ?? []).filter((x) => x.state === 'waiting' || x.state === 'set');
  if (!shown.length) return null;
  const timeOf = (x) => tasks.find((t) => t.id === x.task_id)?.due_time ?? null;
  return h('section', { class: 'card stack effects-card', 'aria-label': 'Repeat a task' },
    h('h3', { class: 'summary__heading' }, 'Repeat?'),
    shown.map((x) => h('div', { class: 'stack effects-proposal' },
      h('p', null, '“', userText('bdi', x.label), '”'),
      h('p', { class: 'small' }, [describeRepeat(x.repeat, repeatDay), timeOf(x) && `at ${formatTime(timeOf(x))}`, timesOf(x.repeat) ? `(${timesOf(x.repeat)} times)` : null].filter(Boolean).join(' ')),
      x.said ? h('p', { class: 'muted small' }, 'The note says: “', userText('bdi', x.said), '”') : null,
      x.state === 'set' ? h('p', { class: 'muted small' }, 'The task repeats now.') : null,
      editable ? h('div', { class: 'row' }, x.state === 'set'
        ? h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'rec-repeat', id: rec.id, repeat: x.id, answer: 'undo' } }, 'Undo')
        : [h('button', { type: 'button', class: 'btn btn--small', data: { action: 'rec-repeat', id: rec.id, repeat: x.id, answer: 'yes' } }, 'Repeat'),
          h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'rec-repeat', id: rec.id, repeat: x.id, answer: 'no' } }, 'No')]) : null)));
}
export function partialsCard(rec, { editable = true } = {}) {
  const shown = (rec?.effects?.partials ?? []).filter((x) => x.state === 'changed');
  if (!shown.length) return null;
  return h('section', { class: 'card stack effects-card', 'aria-label': 'Changed by Mullo AI' },
    h('h3', { class: 'summary__heading' }, shown.length === 1 ? 'Mullo AI changed a to-do' : `Mullo AI changed ${shown.length} to-dos`),
    shown.map((x) => h('div', { class: 'stack effects-proposal' },
      h('p', null, userText('bdi', x.left)),
      h('p', { class: 'muted small' }, 'Was “', userText('bdi', x.label), '”. The note says: “', userText('bdi', x.said), '”'),
      editable ? h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'rec-partial-undo', id: rec.id, partial: x.id } }, 'Undo')) : null)));
}
export function maybeCard(rec, { editable = true, gone = () => false, open = null } = {}) {
  const m = rec?.effects?.maybe;
  if (!editable || m?.state !== 'waiting' || !m.id || gone(m.id)) return null;
  const answer = (value, label, ghost) => h('button', { type: 'button', class: ['btn', 'btn--small', ghost && 'btn--ghost'], data: { action: 'rec-maybe', id: rec.id, answer: value } }, label);
  return h('section', { class: 'card stack effects-card', 'aria-label': 'Linked notes' },
    h('p', null, 'Does this continue ', h('a', { href: `#/rec/${encodeURIComponent(m.id)}` }, userText('bdi', m.title || 'an earlier note')), '?', dayOf(m.date)),
    open ? h('p', { class: 'muted small' }, 'Still open there: ', userText('bdi', open)) : null,
    h('div', { class: 'row' }, answer('yes', 'Yes, link it'), answer('no', 'No', true)));
}
export function relatedCard(rec, back = [], { editable = true, gone = () => false } = {}) {
  const mine = relatedRefs(rec).filter((x) => !gone(x.id)).map((x) => ({ ...x, owner: rec.id }));
  const rows = [...mine, ...back.filter((n) => !gone(n.id)).map((n) => ({ ...n, owner: n.id }))];
  if (!rows.length) return null;
  return h('section', { class: 'card stack effects-card', 'aria-label': 'Related notes' },
    h('p', { class: 'small effects-related__head' }, '✦ Related'),
    rows.map((n) => h('div', { class: 'stack effects-related' },
      h('p', null, h('a', { href: `#/rec/${encodeURIComponent(n.id)}` }, userText('bdi', n.title || 'A note')), dayOf(n.date)),
      n.said ? h('p', { class: 'muted small' }, 'About: “', userText('bdi', n.said), '”') : null,
      editable ? h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'rec-related-not', id: n.owner, which: n.which ?? 'main' } }, 'Not related')) : null)));
}
export const aboutNotes = (rec, gone = () => false) => (rec?.effects?.filing?.kind === 'request' ? (rec.effects.filing.notes ?? []).filter((n) => n?.id && !gone(n.id)) : []);
export function filingCard(rec, followUps = [], { editable = true, gone = () => false, where = null, request = null } = {}) {
  const f = rec?.effects?.filing;
  const open = f && f.state !== 'not_this' && (f.kind === 'follow_up' ? Boolean(f.follows?.id) && !gone(f.follows.id) : f.kind === 'request' && !request?.result?.body);
  if (!open && !followUps.length) return null;
  return h('section', { class: 'card stack effects-card', 'aria-label': 'Linked notes' },
    open && f.kind === 'follow_up' ? h('div', { class: 'stack' },
      h('p', null, 'Continues ', h('a', { href: `#/rec/${encodeURIComponent(f.follows.id)}` }, userText('bdi', f.follows.title || 'an earlier note')), dayOf(f.follows.date)),
      f.follows.said ? h('p', { class: 'muted small' }, 'The note says: “', userText('bdi', f.follows.said), '”') : null,
      editable && (f.state === 'waiting' || f.state === 'kept') ? h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'rec-filing-not', id: rec.id } }, 'Not this note')) : null) : null,
    open && f.kind === 'request' ? h('div', { class: 'stack' },
      h('p', null, 'A request: “', userText('bdi', f.request?.instruction ?? ''), '”'),
      f.notes?.length ? h('p', { class: 'muted small' }, 'About ', f.notes.map((n, i) => [i ? ', ' : null,
        h('a', { href: `#/rec/${encodeURIComponent(n.id)}` }, userText('bdi', n.title || 'a note'))])) : null,
      requestStatus(request, where) ? h('p', { class: 'muted small', role: 'status' }, requestStatus(request, where)) : null,
      editable && f.state === 'waiting' ? h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'rec-filing-not', id: rec.id } }, 'Not a request')) : null) : null,
    followUps.length ? h('div', { class: 'stack' },
      h('h3', { class: 'summary__heading' }, followUps.length === 1 ? 'Follow-up' : `${followUps.length} follow-ups`),
      h('ul', { class: 'effects-tasks' }, followUps.map((n) => h('li', null,
        h('a', { href: `#/rec/${encodeURIComponent(n.id)}` }, userText('bdi', n.title || 'A note')), dayOf(n.date))))) : null);
}
export function effectsCard(rec, { canCheck = effectsAllowed(), open = effectsOpen.has(rec?.id) } = {}) {
  const e = withoutReplyCards(rec)?.effects;
  if (!e) return null;
  if (e.state === 'failed' && (e.tries ?? 0) >= MAX_TRIES) {
    if (!canCheck) return null;
    return h('section', { class: 'card stack effects-card' },
      h('p', { class: 'small' }, 'Mullo AI couldn’t check this note against your tasks.'),
      h('button', { type: 'button', class: 'btn btn--small', data: { action: 'rec-effects-again', id: rec.id } }, 'Check again'));
  }
  const shown = (e.proposals ?? [])
    .map((p) => (p.dismissed?.length ? { ...p, tasks: (p.tasks ?? []).filter((t) => !p.dismissed.includes(t.id)) } : p))
    .filter((p) => (p.state === 'waiting' || p.state === 'closed_auto') && p.tasks?.length);
  if (!shown.length) return null;
  const said = (p) => (p.said ? h('p', { class: 'muted small' }, p.from ? `${p.from}’s answer says: “` : 'The note says: “', userText('bdi', p.said), '”') : null);
  const rows = shown.reduce((n, p) => n + p.tasks.length, 0);
  const folds = rows > EFFECTS_OPEN_MAX;
  const toggle = folds
    ? h('button', {
      type: 'button', class: 'effects-toggle', 'aria-expanded': String(open),
      data: { action: 'rec-effects-toggle', id: rec.id },
    },
    h('span', { class: 'effects-toggle__text' }, `${rows} earlier tasks may be done by this note`),
    h('span', { class: 'effects-toggle__more' }, open ? 'Hide' : 'Review'))
    : null;
  if (folds && !open) return h('section', { class: 'card effects-card effects-card--folded', 'aria-label': 'Mullo AI' }, toggle);
  return h('section', { class: 'card stack effects-card', 'aria-label': 'Mullo AI' },
    toggle,
    shown.map((p) => {
      const cancelled = p.status === 'cancelled';
      const left = p.tasks.filter((t) => !(p.closed ?? []).includes(t.id)).length;
      const all = p.why !== 'several' && left > 1;
      return h('div', { class: 'stack effects-proposal' },
        h('h3', { class: 'summary__heading' }, effectsHeading(p, p.tasks.length)),
        h('ul', { class: 'effects-tasks' }, p.tasks.map((t) => effectsTask(rec, p, t))),
        p.state === 'closed_auto' ? null : said(p),
        p.state === 'closed_auto'
          ? h('div', { class: 'row' },
            h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'rec-effects-undo', id: rec.id, proposal: p.id } }, 'Undo'))
          : h('div', { class: 'row' },
            all ? h('button', { type: 'button', class: 'btn btn--small', data: { action: 'rec-effects-done', id: rec.id, proposal: p.id } },
              cancelled ? 'Mark all cancelled' : 'Mark all done') : null,
            h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'rec-effects-not', id: rec.id, proposal: p.id } }, 'Not this')),
        p.state === 'closed_auto' ? said(p) : null);
    }));
}

const QUESTION_WAITING = {
  limit: 'No questions left this month.',
  failed: 'Mullo AI couldn’t answer it yet.',
};
const QUESTION_SKIPPED = {
  off: 'Mullo AI is off for this account',
  switch: 'Answering questions is off in Settings → Mullo AI',
  busy: 'Mullo AI is already getting the answer',
};
export function questionAnswerToast(r) {
  if (r.limit) return { text: r.error ?? 'No questions left this month.', error: true };
  if (r.skipped) return { text: QUESTION_SKIPPED[r.why] ?? QUESTION_SKIPPED.busy, error: false };
  if (!r.ok) return { text: r.error ?? 'Mullo AI couldn’t answer it yet.', error: true };
  return null;
}
export function questionsCard(rec, { canAnswer = answersAllowed() } = {}) {
  const now = Date.now();
  const asked = askedQuestions(rec?.answers, now);
  if (!asked.length) return null;
  return h('section', { class: 'card stack questions-card', 'aria-label': 'Your questions' },
    h('h3', { class: 'summary__heading' }, 'You asked Mullo AI'),
    asked.map((x) => {
      const getting = askingFresh(x, now);
      const waiting = x.state !== 'answered' && !getting && canAnswer;
      return h('div', { class: 'stack question' },
        userText('p', x.q, { class: 'question__q' }),
        x.state === 'answered'
          ? [
            answerRows(x.a ?? '', { cls: 'question__a' }),
            x.sources?.length
              ? h('p', { class: 'muted small question__from' }, 'From ',
                x.sources.map((id, i) => [i ? ', ' : null, h('a', { href: `#/rec/${encodeURIComponent(id)}` }, `Note ${i + 1}`)]))
              : null,
          ]
          : h('p', { class: 'muted small' }, getting ? 'Getting the answer…' : (QUESTION_WAITING[x.why] ?? 'Waiting for an answer.')),
        h('div', { class: 'row' },
          waiting
            ? h('button', { type: 'button', class: 'btn btn--small', data: { action: 'rec-question-answer', id: rec.id, q: x.q } }, 'Answer it')
            : null,
          waiting && x.why === 'limit' ? h('a', { class: 'btn btn--small btn--ghost', href: '#/settings/subscription' }, 'See plans') : null,
          h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'rec-question-dismiss', id: rec.id, q: x.q } }, 'Dismiss')));
    }));
}

const EFFECTS_SKIPPED = {
  off: 'Mullo AI is off for this account',
  own: 'Mullo AI runs on Mullo’s plan, not your own AI key',
  empty: 'Nothing to check in this note',
  busy: 'Mullo AI is already checking this note',
};

on('effects', ({ waiting, closed }) => {
  if (closed) ctx.toast(closed === 1 ? 'Mullo AI closed 1 task' : `Mullo AI closed ${closed} tasks`);
  else if (waiting) ctx.toast(waiting === 1 ? '1 task may be answered by your new note' : `${waiting} tasks may be answered by your new note`);
  ctx.refresh();
});

on('answers', ({ answered }) => {
  if (answered) ctx.toast(answered === 1 ? 'Mullo AI answered your question' : `Mullo AI answered ${answered} questions`);
  ctx.refresh();
});

export const updateOwner = (u) => (u.by === 'mullo-ai' ? 'mullo' : u.by === 'claude' ? 'claude' : 'mine');
const UPDATE_HEADING = { mine: 'Your updates', mullo: 'Updates', claude: 'From Claude' };

export function mulloAiPanel(parts) {
  const shown = parts.filter(Boolean);
  if (!shown.length) return null;
  return h('section', { class: 'ai-panel stack', 'aria-label': 'From Mullo AI' },
    h('div', { class: 'ai-panel__rule' }, h('span', { class: 'ai-panel__label' }, '✦ From Mullo AI')),
    ...shown);
}

const ANSWERED = /^Answered in "([\s\S]*?)": ([\s\S]*)$/;
function updateText(u) {
  if (updateOwner(u) === 'claude') return answerRows(u.text, { cls: 'note-update__text' });
  const m = updateOwner(u) === 'mullo' && u.link ? ANSWERED.exec(u.text) : null;
  if (!m) return userText('p', u.text, { class: 'note-update__text' });
  return h('div', { class: 'note-update__text' },
    h('p', null, 'Answered in ', h('a', { href: `#/rec/${encodeURIComponent(u.link)}` }, userText('bdi', m[1]))),
    userText('p', m[2], { class: 'note-update__said' }));
}

export function updatesView(rec, editable, { who = 'mine', hide = new Set() } = {}) {
  const updates = (rec.updates ?? []).filter((u) => updateOwner(u) === who && !hide.has(u.id));
  if (!updates.length) return null;
  return h('section', { class: 'stack note-updates' },
    updates.length ? h('h3', { class: 'summary__heading' }, UPDATE_HEADING[who]) : null,
    updates.length
      ? h('ul', { class: 'note-updates__list' }, updates.map((u) => h('li', { class: 'note-update' },
        h('span', { class: 'muted small note-update__date' }, relativeDay(u.date)),
        updateText(u),
        u.link && !ANSWERED.test(u.text) ? h('a', { class: 'small note-update__link', href: `#/rec/${encodeURIComponent(u.link)}` }, 'Open that note') : null,
        editable
          ? h('button', { type: 'button', class: 'icon-btn note-update__remove', 'aria-label': 'Remove this update', data: { action: 'update-remove', id: rec.id, update: u.id } }, '×')
          : null)))
      : null);
}

let cutting = null;
const speakersOpen = new Set();
export const speakersOpenOn = (id) => speakersOpen.has(id);
function cutConfirm(rec, segments, items, stamp) {
  return (i) => {
    const end = cutting.side === 'end';
    const n = end ? segments.length - 1 - i : i;
    const lines = `${n} ${n === 1 ? 'line' : 'lines'}`;
    const asked = cutTasksToAsk(items);
    return h('form', {
      class: 'card stack cut-confirm', id: 'cut-confirm', 'aria-labelledby': 'cut-confirm-title',
      data: { action: 'segment-cut', id: rec.id, stamp, index: i, side: cutting.side },
    },
      h('p', { id: 'cut-confirm-title', tabindex: '-1' }, end
        ? `End the note here? The ${lines} after this one go, and the summary and tasks are made again.`
        : `Start the note here? The ${lines} before this one go, and the summary and tasks are made again.`),
      h('p', { class: 'muted small' }, 'Nothing is transcribed again, so no minutes are used. Undo from Activity.'),
      asked.length
        ? h('fieldset', { class: 'stack cut-confirm__tasks' },
          h('legend', { class: 'small' }, 'You changed these tasks. Tick the ones that go too:'),
          asked.map((a) => h('label', { class: 'row format-tasks' },
            h('input', { type: 'checkbox', name: 'drop', value: a.id, id: `cut-drop-${a.id}` }),
            userText('span', a.label))))
        : null,
      h('div', { class: 'row' },
        h('button', { type: 'submit', class: 'btn btn--danger', id: 'cut-go' }, `Cut ${lines}`),
        h('button', { type: 'button', class: 'btn', data: { action: 'segment-cut-cancel' } }, 'Keep them')));
  };
}

function cutLine(cut) {
  if (!cut || (cut.from_ms == null && cut.to_ms == null)) return null;
  const parts = [cut.from_ms != null ? `starts at ${formatClock(cut.from_ms)}` : null, cut.to_ms != null ? `ends at ${formatClock(cut.to_ms)}` : null].filter(Boolean);
  return h('p', { class: 'muted small' }, `This note ${parts.join(' and ')}: the rest was cut. Re-transcribe keeps the cut.`);
}

function renderTab(rec, segments, items, { privateOk, editable, transcript = null, requests = [], requestTasks = new Map(), followUps = [], relatedBack = [], maybeOpen = null, gone = () => false, groups = [], tags = [], live = new Set() }) {
  if (tab === 'summary') {
    const missed = Array.isArray(rec.summary?.missed) ? rec.summary.missed : [];
    return h('div', { class: 'stack' },
      missed.length
        ? h('div', { class: 'notice', role: 'status' },
          h('p', null, missed.length === 1 ? '1 correction you taught may need checking:' : `${missed.length} corrections you taught may need checking:`),
          h('ul', null, missed.map((m) => userText('li', m))),
          h('p', { class: 'small' }, 'If the summary lost it, tap the thumbs-down under it and tell Mullo again.'))
        : null,
      summaryView(withoutTaskBlock(rec, items)),
      editable && votable(rec, { working: working(rec) }) && mulloAccount().user() ? voteRow(rec) : null,
      mulloAiPanel([
        filingCard(rec, followUps, { editable, gone, request: requests.find((q) => q.id === rec.id) ?? null, where: rec.effects?.filing?.kind === 'request' && requests.some((q) => q.id === rec.id && ['waiting', 'sent'].includes(q.state))
          ? claudeWhere(claudeWorking([rec.id], () => ctx.refresh())[rec.id]) : null }),
        maybeCard(rec, { editable, gone, open: maybeOpen }),
        relatedCard(rec, relatedBack, { editable, gone }),
        effectsCard(rec),
        learnedCard(rec, { editable }),
        repeatsCard(rec, items, { editable }),
        partialsCard(rec, { editable }),
        questionsCard(rec),
        updatesView(rec, editable, { who: 'mullo' }),
      ]),
      agentCards(requests, { tasks: requestTasks, about: aboutNotes(rec, gone) }),
      updatesView(rec, editable, { who: 'claude', hide: answersOnCards(requests) }),
      followUpBelow(requests, { about: aboutNotes(rec, gone) }),
      updatesView(rec, editable, { who: 'mine' }),
      rec.engine === 'local' && rec.ai_error
        ? h('p', { class: 'notice' }, `The AI didn’t answer (${rec.ai_error}), so this is the rough offline version. Tap ⋯ at the top, then “Summarise again”.`)
        : rec.engine === 'local'
        ? h('p', { class: 'muted small' }, 'Made on this device by the offline engine (the AI engine is off).')
        : null);
  }
  if (tab === 'actions') {
    const shown = items.filter((a) => a.status !== 'cancelled');
    const drag = desktopTagsOn() && canWrite('action_items');
    const list = (tasks, key) => h('ul', { class: 'action-list', data: { flip: `list-rec${key ? `-${key}` : ''}`, flipMode: 'size' } }, [...tasks]
      .sort((a, b) => (a.status === 'done') - (b.status === 'done'))
      .map((a) => actionRow(a, { ...rowState(a, { drag }), hint: hintFor(a, rec, tags, live), tagMenu: canWrite('action_items') ? tagMenuFor(a, rec.folder_id, tags, live) : null, unsure: (rec.summary?.unsure ?? []).includes(a.label) })));
    const grouped = groups.length > 1;
    return h('div', { class: 'stack' },
      !shown.length ? emptyState('No action items', 'Nothing in this recording sounded like a task.')
        : grouped ? h('div', { class: 'action-groups' }, groups.map((g) => [
          h('h3', { class: 'action-group__head', data: { flip: `group-${g.key}`, ...(drag ? { dropTag: g.key } : {}) } }, `Actions · ${g.label}`),
          g.tasks.length ? list(g.tasks, g.key) : null]))
          : list(shown, null),
      canWrite('action_items')
        ? h('form', { class: 'row', data: { action: 'action-add', id: rec.id } },
          h('input', { name: 'label', dir: 'auto', placeholder: 'Add an action…', 'aria-label': 'New action', data: { draft: `action-${rec.id}` } }),
          h('button', { type: 'submit', class: 'btn' }, 'Add'))
        : null);
  }
  if (tab === 'sections') return sectionsView(rec.sections);
  if (tab === 'visual') {
    const labels = items.filter((a) => a.status !== 'cancelled').map((a) => a.label);
    const stale = visualStale(rec, labels);
    const seen = `${rec.id}|${rec.updated_at}`;
    if (stale && !visualRunning(rec.id) && !visualLooked.has(seen)) { visualLooked.add(seen); followEdits(rec.id).catch(console.warn); }
    return visualView(rec, {
      running: visualRunning(rec.id), editable, sharing: visualSharing, editing: visualEditing, follow: stale ? 'stale' : null, tasks: labels,
      canCopy: !inPhoneApp() && typeof ClipboardItem === 'function' && matchMedia?.('(pointer: fine)')?.matches,
    });
  }

  if (!privateOk) return emptyState('Transcript hidden', 'Your role can see the summary and action items, not the full transcript.');
  if (segments.length) {
    const labels = [...new Set(segments.map((s) => s.speaker).filter(Boolean))];
    return h('div', { class: 'stack' },
      editable ? teachCard(teachOffers) : null,
      editable && summaryStale && !working(rec) && !rec.transcript_only
        ? h('div', { class: 'notice notice--info row' },
          h('span', null, 'The summary and tasks were made from the old words.'),
          h('button', { type: 'button', class: 'btn', data: { action: 'rec-resummarise', id: rec.id } }, 'Update them'))
        : null,
      editable && labels.length ? speakerNamer(rec, labels, { open: speakersOpen.has(rec.id) }) : null,
      rec.transcribed_on === 'phone' ? h('p', { class: 'muted small' }, 'Transcribed on this phone') : null,
      editable && !working(rec) ? h('p', { class: 'muted small' }, 'Tap ✎ to fix a line, or to end or start the note there. Mullo can learn the words it got wrong.') : null,
      cutLine(transcript?.cut),
      transcriptView(segments, {
        gaps: placePauses(segments, rec.pauses, transcript?.cut),
        nameOf: (l) => speakerName(rec, l), seekable: audioParts.length > 0,
        editable: editable && !working(rec), editing: editingLine, recordingId: rec.id,
        cutting: cutting?.index ?? null,
        cutCard: editable && !working(rec) ? cutConfirm(rec, segments, items, transcript?.updated_at) : null,
      }));
  }
  return editable
    ? h('form', { class: 'stack', data: { action: 'rec-save-transcript', id: rec.id } },
      h('p', { class: 'muted' }, 'No transcript yet. Paste or type it - one line per turn, "Name: text" marks the speaker.'),
      h('textarea', { name: 'text', rows: '8', dir: 'auto', data: { draft: `transcript-${rec.id}` } }),
      h('button', { type: 'submit', class: 'btn btn--primary' }, 'Save and summarise'))
    : emptyState('No transcript');
}

const WAIT_WHY = { battery: 'battery low', hot: 'phone is hot', download: 'downloading', failed: 'trying again' };
export function phoneWaitLine({ why } = {}, language = null) {
  if (WAIT_WHY[why]) return `Waiting to transcribe on this phone: ${WAIT_WHY[why]}.`;
  if (why === 'language') {
    const name = language && language !== AUTO ? englishName(language) : null;
    return name ? `Not transcribed: ${name} isn't done on this phone.` : 'Not transcribed: pick a language for this phone in Languages, then Re-transcribe.';
  }
  if (why === 'translation') return 'Not transcribed: translating isn\'t done on this phone.';
  if (why === 'off') return 'Not transcribed: turn on Transcribe on this phone.';
  return 'Couldn\'t be transcribed on this phone.';
}

function transcriptOnlyCard(rec, editable) {
  if (!editable) return null;
  return h('div', { class: 'notice notice--info row' },
    aiEngineOn()
      ? h('button', { type: 'button', class: 'btn', data: { action: 'rec-summarize-one', id: rec.id } }, "Send to Mullo's server for a summary")
      : h('a', { href: '#/settings/subscription' }, 'Summaries come with a Mullo plan'));
}

function longAskCard(rec, editable) {
  const can = editable && canTranscribe();
  return h('div', { class: 'notice notice--info stack', role: 'group', 'aria-labelledby': 'long-ask-text' },
    h('p', { id: 'long-ask-text' }, longAskHere(rec)),
    can
      ? h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'rec-long-yes', id: rec.id } }, 'Transcribe'),
        h('button', { type: 'button', class: 'btn', data: { action: 'rec-long-later' } }, 'Not now'))
      : null);
}

let askingLong = null;
const asksBeforeRetranscribe = (rec) => Boolean(rec) && rec.transcribe_error?.code !== TOO_LARGE_CODE
  && !(rec.transcribe_job && !rec.transcribe_job.phone && (rec.transcribe_job.id || rec.transcribe_job.upload)) && Boolean(longHoldHere(rec));
function longRetranscribeAsk(rec) {
  return h('div', { class: 'stack', role: 'group', 'aria-labelledby': 'long-reask-text' },
    h('p', { id: 'long-reask-text', tabindex: '-1' }, longAskHere(rec)),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'rec-long-retranscribe', id: rec.id } }, 'Transcribe'),
      h('button', { type: 'button', class: 'btn', data: { action: 'rec-long-retranscribe-cancel' } }, 'Not now')));
}

export function transcribeErrorText(rec) {
  const { message, offline, pending, code } = rec.transcribe_error;
  if (code === TOO_LARGE_CODE) return message;
  if (offline) return `${message} Tap Re-transcribe when you have signal${rec.transcribe_job ? ' to collect it' : ''}.`;
  if (pending) return message;
  return `The last transcription didn’t finish: ${message}. Tap Re-transcribe to try again.`;
}

export function transcribeErrorCard(rec) {
  const { code } = rec.transcribe_error;
  if (code === OPENAI_TOO_LONG_CODE) return onPlanCard(rec);
  if (code === TRIAL_LENGTH_CODE) {
    return h('div', { class: 'notice stack' },
      h('p', null, rec.transcribe_error.message),
      h('p', { class: 'muted small' }, 'The recording is kept. It goes to Mullo’s AI by itself once your plan allows it.'),
      h('a', { class: 'btn btn--primary', href: '#/settings/subscription' }, 'See Mullo Pro'));
  }
  if (KEY_PROBLEM_CODES.includes(code)) {
    return h('div', { class: 'notice stack' },
      h('p', null, ownFailureWords(rec.transcribe_error.message)),
      h('a', { class: 'btn btn--primary', href: '#/settings/developers' }, 'Open Developers'));
  }
  if (code === OWN_KEY_RETRY_CODE && ownKeyRetries()) {
    if (rec.transcribe_error.not_sent) {
      return h('div', { class: 'notice stack' },
        h('p', null, ownNotSentText(rec.transcribe_error.message)),
        onPlanOffer(rec, { primary: true }));
    }
    return h('div', { class: 'notice stack' },
      h('p', null, ownRetryText(rec.transcribe_error.message)),
      ownRetryRow(rec));
  }
  return h('p', { class: 'notice' }, transcribeErrorText(rec));
}

export function ownFailureWords(message) {
  const words = String(message ?? '').replace(/^Could not transcribe: /, '').trim();
  return /[.!?]$/.test(words) ? words : `${words}.`;
}
export const ownRetryText = (message) =>
  `Your own key didn’t write this transcript: ${ownFailureWords(message)} Nothing was tried again, since your key pays for each try.`;
export const ownNotSentText = (message) => `Your own key can’t write this transcript. ${ownFailureWords(message)}`;

export const onPlanUsable = ({ proKey = false, plan = null } = {}) => Boolean(proKey) || !plan || Boolean(plan.active);

function onPlanOffer(rec, { primary = false } = {}) {
  if (!onPlanUsable({ proKey: ctx.config?.aiPlan === 'pro', plan: knownPlan(mulloAccount().user()?.id) })) {
    return h('p', { class: 'muted small' }, 'Mullo’s plan could write this one, but this account has no active plan. ',
      h('a', { href: '#/settings/subscription' }, 'See plans'));
  }
  const minutes = Math.max(1, Math.ceil((rec.duration_ms ?? 0) / 60_000));
  return [
    h('button', { type: 'button', class: primary ? 'btn btn--primary' : 'btn', data: { action: 'rec-transcribe-on-plan', id: rec.id } }, 'Transcribe on Mullo’s plan'),
    h('p', { class: 'muted small' }, `Sends this recording’s audio to Mullo’s AI and uses about ${minutes} of your Mullo minutes.${textKey(ownKeys(ctx.config)) ? ' Your own key still writes the summary.' : ''}`),
  ];
}

function onPlanCard(rec) {
  return h('div', { class: 'notice stack' },
    h('p', null, `Your OpenAI key can’t transcribe this one with its speaker-labelling model: it takes recordings up to 23 minutes${rec.duration_ms ? `, and this one is ${formatDuration(rec.duration_ms)}` : ''}.`),
    onPlanOffer(rec, { primary: true }),
    ownKeyRetries() ? otherModelPicker(rec) : null);
}

const ownKeyRetries = () => Boolean(ownTranscriber() && canTranscribe());
const otherModel = { open: null, list: null, error: null };

function ownRetryRow(rec) {
  return h('div', { class: 'stack' },
    h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'rec-own-retry', id: rec.id } }, 'Try again'),
    picksTranscribeModel(ownTranscriber()?.provider) ? otherModelPicker(rec) : onPlanOffer(rec));
}

function otherModelPicker(rec) {
  const open = otherModel.open === rec.id;
  const toggle = h('button', {
    type: 'button', class: 'btn', 'aria-expanded': String(open), data: { action: 'rec-other-model-toggle', id: rec.id },
  }, 'Try another model');
  if (!open) return toggle;
  return h('div', { class: 'stack' }, toggle,
    otherModel.error ? h('p', { class: 'notice notice--alert' }, otherModel.error) : null,
    !otherModel.list && !otherModel.error ? h('p', { class: 'muted small' }, 'Asking your key which models it can use…') : null,
    otherModel.list
      ? h('div', { class: 'set-list' }, otherModel.list.map((m) => h('button', {
        type: 'button', class: 'set-row set-choice', data: { action: 'rec-other-model', id: rec.id, model: m.id },
      }, h('span', { class: 'set-row__text' }, h('span', { class: 'set-row__title' }, m.label), m.line ? h('span', { class: 'set-row__sub' }, m.line) : null))))
      : null,
    h('p', { class: 'muted small' }, 'For this recording only. Your key’s company bills you for the try.'));
}

export const partialText = ({ last_ms, heard_ms }, { own = false } = {}) =>
  `Part of this recording may be missing: the transcript stops at ${formatClock(last_ms)}, and the recording goes on to ${formatClock(heard_ms)}. ${own ? 'Nothing was tried again, since your key pays for each try.' : 'Tap Re-transcribe to try again.'}`;

const working = (rec) => isRunning(rec.id) || rec.status === 'transcribing' || rec.status === 'processing';

function retranscribeRow(rec) {
  const busy = working(rec);
  if (askingLong?.id === rec.id && !busy) return longRetranscribeAsk(rec);
  return h('div', { class: 'retranscribe' },
    languageSelect({ id: 'retranscribe-lang', 'aria-label': 'Language spoken', disabled: busy }, rec.language),
    h('button', {
      type: 'button', class: 'btn btn--primary btn--wide', disabled: busy,
      data: { action: 'rec-retranscribe', id: rec.id },
    }, busy ? 'Transcribing…' : 'Re-transcribe'),
    busy ? h('p', { class: 'muted small retranscribe__note' }, 'Sending the audio to Mullo\'s AI - this can take a minute for long recordings.') : null);
}

function playPart(i, atMs) {
  const player = document.querySelector('audio.player');
  if (!player || !audioParts[i]) return;
  if (i !== partIndex) {
    partIndex = i;
    player.src = audioParts[i].url;
    for (const b of document.querySelectorAll('[data-action="play-part"]')) {
      const on = Number(b.dataset.index) === i;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }
  player.currentTime = Math.max(0, atMs) / 1000;
  player.play().catch(() => {  });
}

function deleteZone(rec) {
  return h('form', { class: 'danger-zone stack', data: { action: 'rec-delete', id: rec.id, stamp: rec.updated_at } },
    h('p', null, 'Delete this recording, its transcript and its action items? You can restore it from Activity.'),
    h('input', { name: 'reason', dir: 'auto', placeholder: 'Why? (optional, kept in Activity)', 'aria-label': 'Reason' }),
    h('div', { class: 'row' },
      h('button', { type: 'submit', class: 'btn btn--danger' }, 'Delete'),
      h('button', { type: 'button', class: 'btn', data: { action: 'rec-delete-cancel' } }, 'Keep it')));
}

function backTo() {
  const back = backLink();
  return h('a', { class: 'back', href: back.hash, data: { action: 'rec-back', previous: back.isPrevious ? '1' : '' } }, `‹ ${back.label}`);
}

async function summariseOnce(id, opts, done) {
  if (isRunning(id)) return null;
  const result = await summariseInBackground(id, opts);
  if (result?.ok) ctx.toast(done);
  return result;
}

export const actions = {
  ...agentActions,
  async 'note-tag-hint-take'(el) { await tagNotes([el.dataset.id], el.dataset.tag); },
  async 'note-tag-hint-off'(el) {
    const rec = await getRecording(el.dataset.id);
    if (!rec) return;
    const res = await dismissNoteTagHint(rec);
    if (res?.ok === false) ctx.toast('That changed meanwhile - try again.', { error: true });
    ctx.refresh({ force: true });
  },
  async 'agent-send'(form) {
    if (claudeSending) return;
    claudeSending = true;
    const button = form.querySelector?.('[type="submit"]');
    if (button) button.disabled = true;
    try {
      const r = await sendToClaude(form.dataset.id, form.elements.text.value);
      if (!r.ok) { ctx.toast(r.error, { error: true }); return; }
      form.elements.text.value = '';
      if (!r.opened) ctx.toast('Saved, but it isn’t in your Mullo account yet, so Claude can’t read it. Tap Open Claude on the note when you’re online.', { error: true });
      chatOpen = false;
      if (r.opened) dropLayer(shutChat); else closeLayer(shutChat);
      tab = 'summary';
    } finally {
      claudeSending = false;
      if (button) button.disabled = false;
      ctx.refresh({ force: true });
    }
  },
  async 'note-restore-deleted'(el) {
    try {
      await restoreDeleted(el.dataset.entry);
      ctx.toast('Restored');
    } catch (err) {
      ctx.toast(err.message, { error: true });
    }
    ctx.refresh({ force: true });
  },
  'rec-tag'(el) { openTagSheet([el.dataset.id]); },

  'rec-back'(el) {
    if (el.dataset.previous) stepBack();
    else ctx.go(el.getAttribute('href'));
  },

  'rec-tab'(el) {
    const order = TABS.map(([value]) => value);
    if (tab !== el.dataset.tab) mark(order.indexOf(el.dataset.tab) > order.indexOf(tab) ? 'rec-tab-next' : 'rec-tab-prev');
    tab = el.dataset.tab;
    ctx.refresh({ force: true });
  },

  'rec-title-edit'() {
    editingTitle = true;
    ctx.refresh({ force: true });
    const focusWhenShown = (tries) => {
      const input = document.getElementById('rec-title');
      if (input) { input.focus(); input.select(); return; }
      if (tries) setTimeout(() => focusWhenShown(tries - 1), 25);
    };
    focusWhenShown(20);
  },

  async 'rec-rename'(el) {
    editingTitle = false;
    const res = await renameRecording({ id: el.dataset.id, updated_at: el.dataset.stamp }, el.value);
    if (res.error) ctx.toast(res.error, { error: true });
    else if (!res.ok) ctx.toast('Someone changed this recording meanwhile - your title was not saved. Try again.', { error: true });
    ctx.refresh({ force: true });
  },

  async 'rec-reprocess'(el) {
    const pick = summarisePick?.id === el.dataset.id ? summarisePick : null;
    const template = pick?.template ?? undefined;
    const model = chosenModel(document.getElementById('rec-model'));
    const write = pick?.other ? document.getElementById('rec-write')?.value ?? pick.write : pick?.write ?? undefined;
    el.disabled = true;
    sheet = null;
    moreRow = null;
    summarisePick = null;
    const rec = await getRecording(el.dataset.id);
    if (rec) noteSummariseAgain(rec);
    ctx.refresh({ force: true });
    await summariseOnce(el.dataset.id, { template, model, write }, 'Summary updated');
    ctx.refresh({ force: true });
  },

  async 'update-add'(form) {
    const input = form.elements.text;
    const res = await addNoteUpdate(form.dataset.id, input.value);
    if (!res.ok) { ctx.toast(res.error, { error: true }); return; }
    input.value = '';
    clearDraft(`update-${form.dataset.id}`);
    chatOpen = false;
    closeLayer(shutChat);
    tab = 'summary';
    ctx.refresh({ force: true });
  },

  async 'update-remove'(el) {
    const rec = await getRecording(el.dataset.id);
    if (!rec) return;
    const res = await removeNoteUpdate(rec, el.dataset.update);
    ctx.toast(res.ok ? 'Update removed. Undo from Activity.' : res.error, { error: !res.ok });
    ctx.refresh({ force: true });
  },

  async 'action-add'(form) {
    const input = form.elements.label;
    const res = await addAction(form.dataset.id, { label: input.value }, { reason: 'added by hand' });
    if (res.error) { ctx.toast(res.error, { error: true }); return; }
    input.value = '';
    clearDraft(`action-${form.dataset.id}`);
    ctx.refresh({ force: true });
  },

  async 'rec-save-transcript'(form) {
    const segments = segmentsFromText(form.elements.text.value);
    if (!segments.length) { ctx.toast('Paste the transcript first'); return; }
    await saveTranscript(form.dataset.id, segments, { origin: 'typed', reason: 'added by hand' });
    form.elements.text.value = '';
    await summariseOnce(form.dataset.id, {}, 'Summarised');
    tab = 'summary';
    ctx.refresh({ force: true });
  },

  'segment-edit'(el) { editingLine = Number(el.dataset.index); cutting = null; ctx.refresh({ force: true }); },
  'segment-cancel'() { editingLine = null; ctx.refresh({ force: true }); },

  'segment-cut-ask'(el) {
    cutting = { index: Number(el.dataset.index), side: el.dataset.side === 'start' ? 'start' : 'end' };
    editingLine = null;
    ctx.refresh({ force: true });
    const focusWhenShown = (tries) => {
      const title = document.getElementById('cut-confirm-title');
      if (title) { title.focus(); return; }
      if (tries) setTimeout(() => focusWhenShown(tries - 1), 25);
    };
    focusWhenShown(20);
  },
  'segment-cut-cancel'() { cutting = null; ctx.refresh({ force: true }); },

  async 'segment-cut'(form) {
    const id = form.dataset.id;
    if (isRunning(id)) return;
    const dropTasks = [...form.querySelectorAll('input[name="drop"]:checked')].map((x) => x.value);
    const res = await cutNote({ id, stamp: form.dataset.stamp }, { index: Number(form.dataset.index), side: form.dataset.side, dropTasks });
    cutting = null;
    if (!res.ok) { ctx.toast(res.error, { error: true }); ctx.refresh({ force: true }); return; }
    const only = Boolean((await getRecording(id))?.transcript_only);
    announce(`${res.removed} ${res.removed === 1 ? 'line' : 'lines'} cut.${only ? '' : ' Making the summary again.'}`);
    ctx.refresh({ force: true });
    const made = await summariseOnce(id, {}, only ? 'Note cut.' : 'Note cut. Summary and tasks made again.');
    if (!made?.ok) summaryStale = true;
    ctx.refresh({ force: true });
  },

  async 'segment-save'(form) {
    const id = form.dataset.id;
    const index = Number(form.dataset.index);
    const t = await transcriptFor(id);
    const line = t?.segments?.[index];
    if (!line) { editingLine = null; ctx.refresh({ force: true }); return; }
    const text = form.elements.text.value.replace(/\s+/g, ' ').trim();
    editingLine = null;
    if (text === line.text) { ctx.refresh({ force: true }); return; }
    const segments = t.segments.map((s, i) => (i === index ? { ...s, text } : s));
    const res = await saveTranscript(id, segments, { language: t.language, origin: t.origin, reason: 'line fixed by hand' });
    if (res && res.ok === false) { ctx.toast('This transcript changed meanwhile - try again.', { error: true }); ctx.refresh({ force: true }); return; }
    const rec = await getRecording(id);
    if (rec) await keepTranscriptFixes(rec, lineFixes(line.text, text));
    const offers = newTeachings(phraseChanges(line.text, text), getSettings().vocabulary);
    teachOffers = [...offers, ...teachOffers].slice(0, 5);
    summaryStale = true;
    ctx.refresh({ force: true });
  },

  'teach-word'(el) {
    const { heard, meant } = el.dataset;
    const result = addVocabulary(teachEntry(meant, heard));
    teachOffers = teachOffers.filter((o) => !(o.heard === heard && o.meant === meant));
    ctx.toast(result === 'full'
      ? 'Names & words is full - remove one in Settings first'
      : `Got it: Mullo will write "${meant}" from now on`, { error: result === 'full' });
    ctx.refresh({ force: true });
  },

  'teach-dismiss'(el) {
    const { heard, meant } = el.dataset;
    teachOffers = teachOffers.filter((o) => !(o.heard === heard && o.meant === meant));
    ctx.refresh({ force: true });
  },

  async 'rec-summarize-one'(el) {
    el.disabled = true;
    await summariseOnce(el.dataset.id, { summarize: true }, 'Summarized');
    tab = 'summary';
    ctx.refresh({ force: true });
  },

  async 'rec-stop'(el) {
    el.disabled = true;
    await stopWork(el.dataset.id);
    ctx.refresh({ force: true });
  },

  async 'rec-resummarise'(el) {
    summaryStale = false;
    await summariseOnce(el.dataset.id, {}, 'Summary and tasks updated');
    tab = 'summary';
    ctx.refresh({ force: true });
  },

  seek(el) {
    const ms = Number(el.dataset.ms);
    let i = 0;
    audioParts.forEach((p, n) => { if (p.offset_ms <= ms) i = n; });
    playPart(i, ms - (audioParts[i]?.offset_ms ?? 0));
  },

  'play-part'(el) { playPart(Number(el.dataset.index), 0); },

  async 'visual-make'(el) {
    const run = makeVisual(el.dataset.id);
    ctx.refresh({ force: true });
    const r = await run;
    if (!r.ok && r.why === 'failed') announce(r.error || 'The visual didn’t come out.');
    ctx.refresh({ force: true });
  },

  'visual-edit'(el) {
    visualEditing = { key: el.dataset.key, field: el.dataset.field };
    ctx.refresh({ force: true });
    requestAnimationFrame(() => { const input = document.getElementById('vis-edit-input'); input?.focus(); input?.select?.(); });
  },
  'visual-edit-cancel'() { visualEditing = null; ctx.refresh({ force: true }); },
  async 'visual-edit-save'(form) {
    const { id, key, field } = form.dataset;
    const value = form.elements.value.value;
    visualEditing = null;
    const r = await editVisual(id, { key, field, value });
    if (!r.ok) ctx.toast('That can’t go there. Check the number or text.', { error: true });
    else ctx.toast('Visual updated', { action: { label: 'Undo', name: 'visual-edit-undo', data: { id, before: JSON.stringify(r.before) } } });
    ctx.refresh({ force: true });
  },
  async 'visual-edit-undo'(el) {
    let before = [];
    try { before = JSON.parse(el.dataset.before ?? '[]'); } catch { before = []; }
    await restoreOverrides(el.dataset.id, Array.isArray(before) ? before : []);
    ctx.refresh({ force: true });
  },

  async 'visual-share'(el) {
    if (visualSharing) return;
    const rec = await getRecording(el.dataset.id);
    const visual = shownVisual(rec, (await actionsFor(rec?.id)).filter((a) => a.status !== 'cancelled').map((a) => a.label));
    if (!visual) return;
    const kind = el.dataset.kind;
    visualSharing = kind;
    ctx.refresh({ force: true });
    try {
      const meta = { title: rec.title, when: [rec.local_date, rec.duration_ms ? formatDuration(rec.duration_ms) : null].filter(Boolean).join(' · ') };
      if (kind === 'copy') {
        ctx.toast(await copyImage(await visualPng(visual, meta)) ? 'Picture copied' : 'This browser can’t copy a picture. Use Share picture.', { error: false });
        return;
      }
      const blob = kind === 'pdf' ? await visualPdf(visual, meta) : await visualPng(visual, meta);
      const r = await shareFile(rec.title || 'Mullo visual', blob);
      if (r === 'saved') ctx.toast(kind === 'pdf' ? 'PDF saved to your downloads' : 'Picture saved to your downloads');
      else if (r === 'unsupported') ctx.toast('Update the Mullo app to share this. For now, take a screenshot.', { error: true });
    } catch (err) {
      ctx.toast(`Couldn’t make it: ${err?.message ?? err}`, { error: true });
    } finally {
      visualSharing = null;
      ctx.refresh({ force: true });
    }
  },

  'visual-at'(el) {
    const ms = Number(el.dataset.ms);
    if (audioParts.length) {
      let i = 0;
      audioParts.forEach((p, n) => { if (p.offset_ms <= ms) i = n; });
      playPart(i, ms - (audioParts[i]?.offset_ms ?? 0));
      return;
    }
    mark('rec-tab-next');
    tab = 'transcript';
    ctx.refresh({ force: true });
    requestAnimationFrame(() => {
      const lines = [...document.querySelectorAll('.transcript__turn[data-ms]')];
      const line = lines.filter((li) => Number(li.dataset.ms) <= ms).at(-1) ?? lines[0];
      line?.scrollIntoView({ block: 'center' });
    });
  },

  'speakers-toggle'(el) {
    const id = el.dataset.id;
    if (speakersOpen.has(id)) speakersOpen.delete(id); else speakersOpen.add(id);
  },

  async 'speaker-name'(el) {
    speakersOpen.add(el.dataset.id);
    const rec = await getRecording(el.dataset.id);
    if (!rec) return;
    const res = await nameSpeaker(rec, el.dataset.label, el.value);
    if (!res.ok) ctx.toast('This recording changed meanwhile - try again.', { error: true });
    else ctx.toast(el.value.trim() ? `${el.dataset.label} is now ${el.value.trim()} - tap “Summarise again” to use the name` : 'Name removed');
    ctx.refresh();
  },

  async 'rec-retranscribe'(el) {
    const id = el.dataset.id;
    if (isRunning(id)) return;
    const language = document.getElementById('retranscribe-lang')?.value;
    if (asksBeforeRetranscribe(await getRecording(id))) {
      askingLong = { id, language };
      ctx.refresh({ force: true });
      const focusWhenShown = (tries) => {
        const text = document.getElementById('long-reask-text');
        if (text) { text.focus(); return; }
        if (tries) setTimeout(() => focusWhenShown(tries - 1), 25);
      };
      focusWhenShown(20);
      return;
    }
    retranscribeInBackground(id, { language, strict: true });
    ctx.toast('Re-transcribing in the background - the old transcript stays in Activity');
    ctx.refresh({ force: true });
  },
  'rec-long-retranscribe'(el) {
    const id = el.dataset.id;
    const language = askingLong?.id === id ? askingLong.language : undefined;
    askingLong = null;
    if (isRunning(id)) return;
    retranscribeInBackground(id, { language, strict: true, confirmed: true });
    ctx.toast('Re-transcribing in the background - the old transcript stays in Activity');
    ctx.refresh({ force: true });
  },
  'rec-long-retranscribe-cancel'() {
    askingLong = null;
    ctx.refresh({ force: true });
    document.querySelector('[data-action="rec-retranscribe"]')?.focus();
  },
  'rec-long-yes'(el) {
    transcribeLongNote(el.dataset.id);
    ctx.refresh({ force: true });
  },
  'rec-long-later'() {
    const back = backLink();
    if (back.isPrevious) stepBack();
    else ctx.go(back.hash);
  },

  'rec-own-retry'(el) {
    const id = el.dataset.id;
    if (isRunning(id)) return;
    retranscribeInBackground(id);
    ctx.toast('Trying again in the background');
    ctx.refresh({ force: true });
  },
  async 'rec-other-model-toggle'(el) {
    const id = el.dataset.id;
    otherModel.open = otherModel.open === id ? null : id;
    if (otherModel.open && !otherModel.list) {
      ctx.refresh({ force: true });
      try { otherModel.list = (await ownTranscribeModels()).models; otherModel.error = null; } catch (err) { otherModel.error = err.message; }
    }
    ctx.refresh({ force: true });
  },
  'rec-other-model'(el) {
    const id = el.dataset.id;
    if (isRunning(id)) return;
    otherModel.open = null;
    retranscribeInBackground(id, { model: el.dataset.model });
    ctx.toast('Transcribing with that model in the background');
    ctx.refresh({ force: true });
  },

  'rec-transcribe-on-plan'(el) {
    const id = el.dataset.id;
    if (isRunning(id)) return;
    retranscribeInBackground(id, { onPlan: true, confirmed: true });
    ctx.toast('Transcribing on Mullo’s plan in the background');
    ctx.refresh({ force: true });
  },

  async 'rec-share'(el) {
    const out = await shareableText(el.dataset.id);
    if (!out) return;
    const result = await shareText(out.title, out.text, { caption: out.caption });
    if (result === 'copied') ctx.toast('Copied - paste it anywhere');
    else if (result === 'failed') ctx.toast('Sharing isn’t available here', { error: true });
  },

  async 'rec-copy'(el) {
    const out = await shareableText(el.dataset.id);
    if (!out) return;
    const copied = await copyText(out.text);
    ctx.toast(copied ? 'Copied - paste it anywhere' : 'Couldn’t copy here', { error: !copied });
  },

  async 'rec-fix-name'(form) {
    const id = form.dataset.id;
    const heard = form.elements.wrong.value.replace(/\s+/g, ' ').trim();
    const meant = form.elements.right.value.replace(/\s+/g, ' ').trim();
    const res = await fixNameInNote({ id, updated_at: form.dataset.stamp }, heard, meant);
    if (!res.ok && !res.count) { ctx.toast(res.error, { error: true }); ctx.refresh({ force: true }); return; }
    if (!res.ok) ctx.toast(res.error, { error: true });
    fixResult = { id, heard, meant, count: res.count, taught: false };
    if (res.count) {
      const now = await getRecording(id);
      if (now) noteSummaryEdit(now);
      form.elements.wrong.value = '';
      form.elements.right.value = '';
      clearDraft(`fix-wrong-${id}`);
      clearDraft(`fix-right-${id}`);
    }
    announce(res.count ? `Fixed in ${res.count} ${res.count === 1 ? 'place' : 'places'}` : `${heard} is not in this note`);
    ctx.refresh({ force: true });
  },

  'rec-fix-teach'() {
    if (!fixResult) return;
    const result = addVocabulary(teachEntry(fixResult.meant, fixResult.heard));
    fixResult = { ...fixResult, taught: true };
    ctx.toast(result === 'full'
      ? 'Names & words is full - remove one in Settings first'
      : `Got it: Mullo will write "${fixResult.meant}" from now on`, { error: result === 'full' });
    ctx.refresh({ force: true });
  },

  async 'rec-teach'(form) {
    const id = form.dataset.id;
    const text = form.elements.text.value.replace(/\s+/g, ' ').trim();
    if (!text || teachView?.busy) return;
    const was = teachView?.id === id ? teachView : null;
    if (!was) endTeach(teachView);
    const p = was?.preview;
    const turns = p && !p.local && !p.question ? [...was.turns, { text: was.last, understood: p.understood, changes: p.changes }]
      : p?.question ? [...was.turns, { text: was.last, understood: p.question, changes: [] }] : [];
    teachView = { id, busy: true, first: was?.first ?? text, last: text, turns, preview: p ?? null, ticked: was?.ticked ?? new Set(), taught: new Set(), waits: was?.waits ?? [] };
    ctx.refresh({ force: true });
    const asked = Date.now();
    const res = await askTeach(id, text, turns);
    if (!res.local) teachView = { ...teachView, waits: [...teachView.waits, Date.now() - asked] };
    if (!res.ok) {
      teachView = { ...teachView, busy: false, failed: true };
      ctx.toast(res.error, { error: true });
      ctx.refresh({ force: true });
      return;
    }
    teachView = { ...teachView, busy: false, preview: res, ticked: new Set((res.changes ?? []).map((c) => c.ref)) };
    const field = document.getElementById(TEACH_BOX);
    if (field) field.value = '';
    clearDraft(`teach-${id}`);
    announce(res.question ? res.question : res.local ? `${res.local.count} places to fix` : `${res.changes.length} changes to look at`);
    ctx.refresh({ force: true });
  },

  'rec-teach-tick'(el) {
    if (!teachView?.preview) return;
    const ticked = new Set(teachView.ticked);
    if (el.checked) ticked.add(el.dataset.ref); else ticked.delete(el.dataset.ref);
    teachView = { ...teachView, ticked };
    ctx.refresh({ force: true });
  },

  'rec-teach-tick-group'(el) {
    if (!teachView?.preview) return;
    const g = groupChanges(teachView.preview.changes).find((x) => x.name === el.dataset.group);
    if (!g) return;
    const ticked = new Set(teachView.ticked);
    for (const c of g.changes) { if (el.checked) ticked.add(c.ref); else ticked.delete(c.ref); }
    teachView = { ...teachView, ticked };
    ctx.refresh({ force: true });
  },

  'rec-teach-open'(el) {
    if (!teachView?.preview) return;
    const open = new Set(teachView.open ?? []);
    if (open.has(el.dataset.group)) open.delete(el.dataset.group); else open.add(el.dataset.group);
    teachView = { ...teachView, open };
    ctx.refresh({ force: true });
  },

  async 'rec-teach-apply'(el) {
    const v = teachView;
    if (!v?.preview || v.busy) return;
    const said = [...(v.turns ?? []).map((t) => t.text), v.last].filter(Boolean);
    const res = await applyTeach(el.dataset.id, { ...v.preview, text: v.first, said }, [...v.ticked]);
    if (!res.ok && !res.count) { ctx.toast(res.error, { error: true }); return; }
    const SUMMARY_KINDS = ['summary', 'section_summary', 'section_title'];
    const touched = v.preview.local || v.preview.changes?.some((c) => v.ticked.has(c.ref) && SUMMARY_KINDS.includes(c.kind));
    if (res.count && touched) { const now = await getRecording(el.dataset.id); if (now) noteSummaryEdit(now); }
    if (!res.ok) ctx.toast(res.error, { error: true });
    const lessons = v.preview.local
      ? [{ text: teachEntry(v.preview.local.meant, v.preview.local.heard), kind: 'term' }]
      : v.preview.lessons ?? [];
    const s = getSettings();
    const fits = !s.learn ? [] : lessons.filter((l) => (l.kind === 'term'
      ? l.text.length <= 60 && !s.vocabulary?.includes(l.text)
      : !s.memory.some((m) => m.toLocaleLowerCase() === l.text.toLocaleLowerCase())));
    teachView = { ...v, done: { count: res.count, lessons: fits }, reported: true };
    reportTeach({ outcome: v.preview.local ? 'local' : 'applied', preview: v.preview, ticked: [...v.ticked], rounds: v.turns?.length ?? 0, waits: v.waits ?? [], text: v.first ?? '', platform: teachPlatform() },
      res.batch ? { recId: el.dataset.id, batch: res.batch } : null);
    announce(`Applied ${res.count} ${res.count === 1 ? 'change' : 'changes'}`);
    ctx.refresh({ force: true });
  },

  'rec-teach-remember'(el) {
    if (!teachView) return;
    const term = el.dataset.kind === 'term';
    const result = term ? addVocabulary(el.dataset.text) : addMemory(el.dataset.text);
    teachView = { ...teachView, taught: new Set([...teachView.taught, el.dataset.text]) };
    const where = term ? 'Names & words' : 'Memory';
    ctx.toast(result === 'full' ? `${where} is full - remove a line in Settings, Memory first` : `Added to ${where}`, { error: result === 'full' });
    ctx.refresh({ force: true });
  },

  async 'rec-effects-done'(el) {
    const { id, proposal, task } = el.dataset;
    const r = await applyProposal(id, proposal, task ? { taskIds: [task] } : {});
    const undo = { action: { label: 'Undo', name: 'rec-effects-undo', data: { id, proposal, batch: r.batch } } };
    if (!r.ok) ctx.toast(r.error, { error: true });
    else if (r.closed === 1 && r.skipped === 1 && r.next) ctx.toast(`Skipped, next on ${relativeDay(r.next)}`, undo);
    else {
      const p = (await getRecording(id))?.effects?.proposals?.find((x) => x.id === proposal);
      const label = r.closed === 1 ? p?.tasks?.find((t) => t.id === (task ?? p.closed?.at(-1)))?.label : null;
      ctx.toast(label ? `${p.status === 'cancelled' ? 'Cancelled' : 'Done'}: ${label.length > 60 ? `${label.slice(0, 59).trimEnd()}…` : label}` : `Marked ${r.closed} tasks`, undo);
    }
    ctx.refresh({ force: true });
  },
  async 'rec-effects-end'(el) {
    const { id, proposal, task } = el.dataset;
    const r = await applyProposal(id, proposal, { taskIds: [task], end: true });
    if (!r.ok) ctx.toast(r.error, { error: true });
    else ctx.toast('Series ended', { action: { label: 'Undo', name: 'rec-effects-undo', data: { id, proposal, batch: r.batch } } });
    ctx.refresh({ force: true });
  },
  'rec-effects-toggle'(el) {
    const id = el.dataset.id;
    if (effectsOpen.has(id)) effectsOpen.delete(id); else effectsOpen.add(id);
    ctx.refresh({ force: true });
  },
  async 'rec-partial-undo'(el) {
    el.disabled = true;
    const res = await undoPartial(el.dataset.id, el.dataset.partial);
    if (res?.ok === false) ctx.toast(res.error ?? 'It changed meanwhile.', { error: true });
    ctx.refresh({ force: true });
  },
  async 'rec-repeat'(el) {
    const r = await answerRepeat(el.dataset.id, el.dataset.repeat, el.dataset.answer);
    if (!r.ok) ctx.toast(r.error ?? 'Could not save that - try again.', { error: true });
    else if (el.dataset.answer === 'yes') ctx.toast('The task repeats now');
    else if (el.dataset.answer === 'undo') ctx.toast('No longer repeats');
    ctx.refresh({ force: true });
  },
  async 'rec-learn'(el) {
    const r = await learnFact(el.dataset.id, el.dataset.fact, el.dataset.answer);
    if (!r.ok) ctx.toast(r.error ?? 'Could not save that - try again.', { error: true });
    else if (r.full) ctx.toast('Memory is full - remove a line in Settings, Memory first', { error: true });
    else if (el.dataset.answer === 'keep') ctx.toast(r.state === 'known' ? 'Memory already has it' : r.state === 'no' ? 'That line has changed since - nothing to do' : 'Memory updated');
    else if (el.dataset.answer === 'undo') ctx.toast('Undone in Memory');
    ctx.refresh({ force: true });
  },
  async 'rec-related-not'(el) {
    const r = await answerRelated(el.dataset.id, el.dataset.which);
    if (!r.ok) ctx.toast(r.error ?? 'Could not save that - try again.', { error: true });
    ctx.refresh({ force: true });
  },
  async 'rec-maybe'(el) {
    const r = await answerMaybe(el.dataset.id, el.dataset.answer);
    if (!r.ok) ctx.toast(r.error ?? 'Could not save that - try again.', { error: true });
    ctx.refresh({ force: true });
    if (r.ok) r.checked.then(() => ctx.refresh());
  },
  async 'rec-filing-not'(el) {
    const r = await answerFiling(el.dataset.id, 'not_this');
    if (!r.ok) ctx.toast(r.error ?? 'Could not save that - try again.', { error: true });
    ctx.refresh({ force: true });
  },
  async 'rec-effects-not'(el) {
    const r = await dismissProposal(el.dataset.id, el.dataset.proposal);
    if (!r.ok) ctx.toast(r.error ?? 'Could not save that - try again.', { error: true });
    ctx.refresh({ force: true });
  },
  async 'rec-effects-undo'(el) {
    const r = await undoProposal(el.dataset.id, el.dataset.proposal, el.dataset.batch ? { batch: el.dataset.batch } : {});
    ctx.toast(r.ok ? (r.kept ? 'Undone, except tasks you changed since' : 'Undone') : r.error, r.ok ? {} : { error: true });
    ctx.refresh({ force: true });
  },
  async 'rec-effects-again'(el) {
    el.disabled = true;
    const r = await runEffects(el.dataset.id, { force: true });
    if (r.skipped) ctx.toast(EFFECTS_SKIPPED[r.why] ?? EFFECTS_SKIPPED.busy);
    else if (!r.ok) ctx.toast(r.error ?? 'Mullo AI couldn’t check it.', { error: true });
    ctx.refresh({ force: true });
  },
  async 'rec-question-answer'(el) {
    el.disabled = true;
    const r = await answerWaiting(el.dataset.id, { force: true, only: el.dataset.q });
    const t = questionAnswerToast(r);
    if (t) ctx.toast(t.text, t.error ? { error: true } : {});
    ctx.refresh({ force: true });
  },
  async 'rec-question-dismiss'(el) {
    el.disabled = true;
    const r = await dismissQuestion(el.dataset.id, el.dataset.q);
    if (!r.ok) ctx.toast(r.error ?? 'Could not save that - try again.', { error: true });
    ctx.refresh({ force: true });
  },

  'rec-teach-reset'(el) {
    endTeach(teachView);
    teachView = { id: el.dataset.id, ticked: new Set(), taught: new Set(), turns: [] };
    teachView.preview = null;
    ctx.refresh({ force: true });
  },

  'rec-sheet'(el) {
    sheet = sheet === el.dataset.sheet ? null : el.dataset.sheet;
    fixResult = null;
    if (moreRow === 'teach') foldTeach();
    moreRow = null;
    summarisePick = null;
    if (sheet) mark('rec-sheet');
    if (sheet === 'more') modelsAsked = false;
    confirmingDelete = false;
    ctx.refresh({ force: true });
  },

  async 'rec-chat'(form) {
    const field = form.elements.message;
    const text = field.value;
    if (!text.trim() || isThinking()) return;
    askAbout(form.dataset.id);
    field.value = '';
    clearDraft(`rec-chat-${form.dataset.id}`);
    field.blur();
    if (!chatOpen) mark('chat-sheet');
    chatOpen = true;
    openLayer(shutChat);
    chatToEnd = true;
    if (!(await sendMessage(text, { note: form.dataset.id }))) field.value = text;
  },

  async 'rec-chat-starter'(el) {
    if (isThinking()) return;
    askAbout(el.dataset.id);
    chatToEnd = true;
    await sendMessage(el.dataset.text, { note: el.dataset.id });
  },

  'rec-sheet-tab'(el) {
    sheetTab = el.dataset.tab;
    ctx.refresh({ force: true });
  },

  'rec-chat-open'() {
    if (!sheetTabs.length) return;
    if (!chatOpen) sheetTab = sheetTabs[0];
    mark('chat-sheet');
    chatOpen = true;
    openLayer(shutChat);
    chatToEnd = true;
    ctx.refresh({ force: true });
  },

  async 'rec-chat-close'() {
    if (!chatOpen) return;
    const sheet = document.querySelector('.chat-sheet');
    if (closedByDrag(sheet)) skipNext();
    else await shrinkInto(sheet, 'rec-chat', document.querySelector('.chat-sheet-backdrop'));
    chatOpen = false;
    closeLayer(shutChat);
    ctx.refresh({ force: true });
  },

  'rec-chat-new'() {
    if (isThinking()) return;
    newChat();
    clearChatError();
    ctx.refresh({ force: true });
  },

  'rec-delete-ask'() { confirmingDelete = true; ctx.refresh({ force: true }); },
  'rec-delete-cancel'() { confirmingDelete = false; moreRow = null; ctx.refresh({ force: true }); },

  'rec-more-row'(el) {
    if (moreRow === 'teach') foldTeach();
    moreRow = moreRow === el.dataset.row ? null : el.dataset.row;
    confirmingDelete = moreRow === 'delete';
    ctx.refresh({ force: true });
  },
  'rec-pick-format'(el) {
    if (!summarisePick) return;
    summarisePick = { ...summarisePick, template: el.dataset.value };
    ctx.refresh({ force: true });
  },
  'rec-pick-write'(el) {
    if (!summarisePick) return;
    const other = el.dataset.value === 'other';
    summarisePick = { ...summarisePick, other, ...(other ? {} : { write: el.dataset.value }) };
    ctx.refresh({ force: true });
  },

  'rec-teach-done'() {
    foldTeach();
    moreRow = null;
    ctx.refresh({ force: true });
  },

  ...voteActions,

  async 'rec-delete'(form) {
    const rec = await getRecording(form.dataset.id);
    if (!rec) return;
    const res = await deleteRecording(rec, { reason: form.elements.reason.value.trim() || null });
    confirmingDelete = false;
    if (!res.ok) { ctx.toast('It changed meanwhile - have another look before deleting.', { error: true }); ctx.refresh({ force: true }); return; }
    ctx.toast('Recording deleted - restore it from Activity if needed');
    ctx.go('#/library');
  },
};

useVoteHooks({
  recording: getRecording,
  openSummariseAgain: (id) => {
    if (shownId !== id) return;
    sheet = 'more';
    moreRow = 'summarise';
    summarisePick = null;
    modelsAsked = false;
    mark('rec-sheet');
    ctx.refresh({ force: true });
  },
});
