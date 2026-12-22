import { h, userText } from '../dom.js';
import { languageSelect } from '../components.js';
import { ctx } from '../context.js';
import { clearDraft } from '../drafts.js';
import { getSettings, updateSettings, parseVocabulary, SAME, MAX_VOCABULARY } from '../../core/settings.js';
import { languageGroups, languageLabel, AUTO, englishName } from '../../core/languages.js';
import { onPhoneAvailable, onPhoneStatus, setOnPhone, removeOnPhone } from '../../domain/engines/phone.js';
import { switchesSoon } from '../../domain/switches.js';
import { resumeWaiting } from '../../domain/jobs.js';
import { monthUsage } from '../../core/usage.js';
import { canReach, getSession } from '../../core/auth.js';
import { driverKind, db } from '../../core/db.js';
import { templateText, instructionLines, MAX_CUSTOM_TEMPLATES, STYLE_MAX } from '../../domain/templates.js';
import { allFormats, customFormats, formatFor, saveFormat, deleteFormat } from '../../domain/formats.js';
import { listRecordings, getRecording } from '../../domain/recordings.js';
import { aiAccount, billingPortal, ownTranscribeModels, ownSummaryModels } from '../../domain/pipeline.js';
import { photoFor, shrinkPhoto, savePhoto, removePhoto } from '../../core/profile-photo.js';
import {
  ownAi, ownStt, ownKeys, transcriptKey, textKey, keepOwnAi, keepOwnStt, dropOwnAi, dropOwnStt, addOwnKey, canKeepStt, keyNote, clearKeyNote, transcribeModelView,
  PROVIDER_LABEL, PROVIDER_BILLER, STT_NEEDS_UPDATE, transcribesWith, picksTranscribeModel, picksSummaryModel, speechEngineKey, SUMMARY_DEFAULT_LABEL, keyWaitsForSignIn, mulloSignInHref,
} from '../../core/own-ai.js';
import { requestsByNote } from '../../domain/agent.js';
import { inAndroidApp, saveProKey, removeProKey, proKeyHint, copyText, askToUseServer, askToUseMulloServer, finishServerChange } from '../../core/native.js';
import { account, mulloAccount, twoAccounts, signInNonce, deviceSessionStore, mulloSessionStore } from '../../core/account.js';
import { checkServer, keepBrowserServer, dropBrowserServer } from '../../core/own-server.js';
import { mulloServerOf, connectedApps as appsOfAccount, forgetConnectedApps } from '../../core/connected-apps.js';
import { knownPlan, rememberPlan, planLine, planLeft, planLow, minutesLeft, backOnWords, givenUntil, questionsLine } from '../../core/ai-plan.js';
import { noteTicked } from '../../core/legal.js';
import { googleSignInAvailable, googleIdToken, appleSignInAvailable, appleIdToken, appleAuthCode, appleCodeAvailable } from '../../core/native.js';
import { resetBeforeSignOut } from '../../domain/review-reset.js';
import { linkDevice, syncNow, retryNow, status as cloudStatus, compareCounts, clashes, clearClashes, clearJoined, forgetAccountCopy, useForeignHere, switchToThisAccount, SCHEMA_STEP } from '../../core/cloud-sync.js';
import { loadStorage, removeRecordingAudio, removeOldAudio, freeDeletedAudio, formatBytes, OLD_AFTER_DAYS, loadKeepReport, expireAudio } from '../../domain/storage.js';
import { timeOfDay, relativeDay, localDate, formatTime } from '../../core/dates.js';
import { googleAvailable, googleOn, googleStatus, connectGoogle, disconnectGoogle, syncGoogle, lastGoogleSync } from '../../domain/google.js';
import { wrapupOn } from '../wrapup.js';
import { appBuild, inPhoneApp, remindersOnPhone, exactRemindersAllowed, morningOnPhone, eveningOnPhone, afternoonOnPhone, storeKind, storeProducts, storeManage, storeSellsMax, pushOnPhone } from '../../core/native.js';
import { syncPush, pushBeforeSignOut } from '../../domain/push.js';
import { storeReady, buyPlan, restorePlan } from '../../domain/store.js';
import { closingDate } from '../../domain/closing.js';

import { parseRoute, previousHash } from '../router.js';
import { mark, take } from '../motion.js';
import { claimCardState, claimTrial, giftWords, claimedWords, ownKeyPays, ownKeyThinks, waitWords, HELD_WORDS } from '../../domain/trial-offer.js';
import { loadModels, pickModel, pickerRows, lockedWords, isOpenAI, openaiAgreed, agreeToOpenAI } from '../../core/models.js';
import { reportNote, reportAbout, lastScreen, detailsNow, detailsText, platformOf, mailtoHref, shrinkImage, sendReport, MAX_TEXT } from '../../domain/report.js';
import { registerActions } from '../../events.js';
import { live, answer, askAgain, group, rowInner, linkRow, switchRow, subpage, choiceList, hubCopyLine, openOutside, loadMe, busy, isAdminHere, adminKit, loadAdmin, mulloServer } from '../settings/kit.js';
import { reportPage, leave as leaveReport, actions as reportActions } from '../settings/report.js';
import { frame } from '../settings/frame.js';
import { switchTheme } from '../profile-menu.js';
import { memoryPage, memoryImportPage, memoryBuildPage, memoryHistoryPage, leave as leaveMemory, actions as memoryActions } from '../settings/memory.js';
import { yourAiCard, apiKeysCard, hostOf, serverCard, claudeRequestsPage, connectionsPage, googlePage, leave as leaveConnections, actions as connectionsActions } from '../settings/connections.js';
import { signIn, mulloIn, currentPlan, planBadge, avatar, planRing, subscriptionSubtitle, subscriptionPage, accountPage, mulloAccountPage } from '../settings/account.js';
import { developersSubtitle, developersPage } from '../settings/developers.js';
import { actions as accountActions } from '../settings/account.js';
import { actions as developersActions } from '../settings/developers.js';
export { planBadge } from '../settings/account.js';
export { transcriptionKeyCard, thinkingKeyCard, aiIntro } from '../settings/developers.js';
export { leaveMulloServer, focused } from '../settings/connections.js';

export const screen = 'settings';

const APPEARANCE_LABEL = { system: 'Match system', dark: 'Dark', light: 'Light' };
let storageConfirm = null;
let formatEditing = null;
let formatDeleting = null;

let liveSection;
let liveUser = null;

export function aiMonthLines(plan) {
  const m = plan?.aiMonth;
  if (!m) return [];
  const amount = (side) => {
    const open = side.unknown > 0 || side.unpriced;
    const sum = `$${(side.cost ?? 0).toFixed(2)}`;
    const text = !open ? `≈ ${sum}` : side.cost > 0 ? `at least ${sum}` : 'cost unknown';
    return `${text}${side.unpriced ? ' (some models have no price yet)' : ''}`;
  };
  const lines = [];
  if (m.own?.calls) lines.push(`Your key this month: ${amount(m.own)}, ${m.own.calls} calls · your AI company's bill is the final word`);
  if (plan.admin && m.mullo?.calls) lines.push(`Mullo's AI cost for your account: ${amount(m.mullo)}`);
  if (!lines.length) return [];
  const [y, mo] = String(m.month ?? '').split('-').map(Number);
  const resets = y && mo ? new Date(Date.UTC(y, mo, 1, 12)).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }) : null;
  if (resets) lines[lines.length - 1] += ` · resets ${resets}, Pacific time`;
  return lines;
}

function costLine(plan) {
  const lines = aiMonthLines(plan);
  return lines.length ? lines.map((l) => h('p', { class: 'usage__foot' }, l)) : null;
}

async function hub() {
  const s = getSettings();
  const recordings = await listRecordings();
  const usage = monthUsage(recordings);
  const estimate = await db.estimate().catch(() => null);
  const used = estimate?.usage != null ? ` · ${formatBytes(estimate.usage)}` : '';
  const session = getSession();

  const signedIn = Boolean(account().user());
  const plan = currentPlan();
  const ownHost = ctx.config?.ownServer ? hostOf(ctx.config.supabaseUrl) : null;
  const badge = ownHost && !signedIn ? null : planBadge(plan);
  const profile = [
    planRing(plan, avatar(session?.displayName)),
    h('span', { class: 'profile__text' },
      h('span', { class: 'profile__top' },
        signedIn
          ? userText('span', session.displayName, { class: 'profile__name profile__name--email' })
          : h('span', { class: 'profile__name' }, account().on ? 'Sign in' : (session?.displayName ?? '-')),
        badge ? h('span', { class: `plan-badge plan-badge--${badge.toLowerCase()}` }, badge) : null),
      planLeft(plan) !== null ? h('span', { class: `profile__plan${planLow(plan) ? ' is-low' : ''}` }, planLine(plan)) : null,
      h('span', { class: 'profile__sub' }, signedIn
        ? hubCopyLine()
        : !account().on ? 'Saved on this device'
          : ownHost ? `Keep your notes on your own server, ${ownHost}` : 'Keep your notes in your Mullo account')),
  ];

  return h('div', { class: 'set-hub' },
    h('div', { class: 'set-head' },
      h('h1', { class: 'set-head__title' }, 'Settings'),
      h('button', { type: 'button', class: 'set-head__close', 'aria-label': 'Close settings', title: 'Close settings', data: { action: 'settings-close' } }, '✕')),
    account().on
      ? h('a', { class: 'profile profile--link', href: '#/settings/account' }, profile, h('span', { class: 'set-row__chev', 'aria-hidden': 'true' }, '›'))
      : h('header', { class: 'profile' }, profile),

    h('section', { class: 'usage' },
      h('h2', { class: 'usage__title' }, 'This month'),
      h('div', { class: 'usage__tiles' },
        h('div', { class: 'usage__tile' }, h('span', { class: 'usage__label' }, 'Recorded'), h('span', { class: 'usage__value' }, `${Math.round(usage.minutes)} min`)),
        h('div', { class: 'usage__tile' }, h('span', { class: 'usage__label' }, 'Questions asked'), h('span', { class: 'usage__value' }, String(usage.questions)))),
      costLine(plan)),

    planHere()
      ? marked('plan', group('Your plan',
        linkRow('#/settings/subscription', '💳', 'Subscription', subscriptionSubtitle())))
      : null,

    marked('rec', group('Recording & transcription',
      linkRow('#/settings/languages', '🎙️', 'Languages',
        `Listen: ${languageLabel(s.listen)} · Transcript: ${s.transcript === SAME ? 'same' : languageLabel(s.transcript)}`),
      memoryHere()
        ? linkRow('#/settings/memory', '🧠', 'Memory',
          `${s.memory.length} ${s.memory.length === 1 ? 'line' : 'lines'} · ${s.vocabulary.length} names & words${s.learn ? '' : ' · off'}`)
        : linkRow('#/settings/names', '✍️', 'Names & words',
          s.vocabulary.length ? `${s.vocabulary.length} saved - spelled right in every transcript` : 'Teach it names it should spell right'),
      linkRow('#/settings/summaries', '📝', 'Summaries', `New recordings: ${formatFor(s.template).label}`))),

    marked('tasks', group('Tasks',
      linkRow('#/settings/tasks', '✅', 'Tasks', tasksSubtitle(s)))),

    mulloAiHere() ? marked('ai', group('Mullo AI',
      linkRow('#/settings/mullo-ai', '✨', 'Mullo AI', mulloAiRowLine(s)))) : null,

    pushOnPhone() ? marked('notify', group('Notifications',
      linkRow('#/settings/notifications', '🔔', 'Notifications', s.pushReady ? 'When a note is ready: on' : 'When a note is ready: off'))) : null,

    marked('conn', group('Connections',
      linkRow('#/settings/connections', '🔌', 'Connections', 'Calendar, notes apps, Claude and ChatGPT'))),

    marked('priv', group('Privacy & data',
      canReach('activity') ? linkRow('#/activity', '🕘', 'Activity', 'Every change, with restore') : null,
      linkRow('#/settings/keep-audio', '🗑️', 'Keep recordings', `Audio: ${KEEP_AUDIO_LABEL[s.keepAudio]}`),
      linkRow('#/settings/server-keep', '⏱️', 'Mullo\'s server', `Keeps a transcript: ${SERVER_KEEP_LABEL[s.serverKeep]}`),
      onPhoneAvailable() ? linkRow('#/settings/on-phone', '📱', 'Transcribe on this phone', onPhoneSubtitle()) : null,
      linkRow('#/settings/storage', '💾', 'Storage', `${driverKind() === 'local' ? 'On this device' : driverKind()}${used}`))),

    marked('disp', group('Display',
      linkRow('#/settings/appearance', '🌓', 'Appearance', APPEARANCE_LABEL[s.appearance]))),

    marked('help', group('Help',
      linkRow('#/settings/report', '🐞', 'Report a problem', 'Tell us what went wrong'),
      mulloServer() ? h('a', { class: 'set-row', href: `${mulloServer()}/accessibility`, data: { action: 'open-legal', page: 'accessibility' } },
        rowInner('♿', 'Accessibility', 'Screen readers, keyboard, text size, and how to reach us'),
        h('span', { class: 'set-row__chev', 'aria-hidden': 'true' }, '›')) : null)),

    marked('dev', group('Developers',
      linkRow('#/settings/developers', '🛠️', 'Developers', developersSubtitle()))),

    adminKit ? marked('admin', adminKit.rows()) : null,

    versionLine(),
    h('p', { class: 'set-version' }, h('a', { href: 'licenses.html#from-app' }, 'Open source licences')),
    h('p', { class: 'set-version' }, h('a', { href: 'whatsnew.html#from-app' }, "What's new")));
}

function tasksSubtitle(s) {
  const drafts = `Drafts ${s.autoDrafts ? 'on' : 'off'}`;
  return remindersOnPhone() ? `${drafts} · Reminders ${s.reminders ? 'on' : 'off'}` : drafts;
}

function tasksPage() {
  const s = getSettings();
  return subpage('Tasks',
    group('Drafts',
      switchRow('autoDrafts', '✨', 'Draft emails and messages for me',
        s.autoDrafts ? 'Email and message tasks get a draft, ready to check and send.' : 'Off: tap "Draft it" on a task when you want one.',
        s.autoDrafts)),
    remindersOnPhone() ? group('Reminders', remindersRows(s)) : null);
}

function notificationsPage() {
  const s = getSettings();
  return subpage('Notifications',
    group('Notes',
      switchRow('pushReady', '🔔', 'Tell me when a note is ready',
        s.pushReady ? 'When Mullo\'s server finishes a note while Mullo is closed, your phone says "Your note is ready".' : 'Off: open Mullo to see finished notes.',
        s.pushReady),
      s.pushReady ? switchRow('pushTitle', '📝', 'Show the note\'s title',
        s.pushTitle ? 'The notification shows the note\'s title, also on the lock screen.' : 'Off: the notification never shows words from your note.',
        s.pushTitle) : null),
    h('p', { class: 'muted' }, 'No notification? Check that Mullo may send notifications in your phone\'s settings.'));
}

function remindersRows(s) {
  return [...ringRows(s), ...morningRows(s), ...afternoonRows(s), ...eveningRows(s)];
}

function afternoonRows(s) {
  if (!afternoonOnPhone() || !wrapupOn()) return [];
  if (!s.afternoonOn) return [switchRow('afternoonOn', '🙋', 'Afternoon check', 'Off: Mullo doesn\'t ask how today is going.', false)];
  return [
    switchRow('afternoonOn', '🙋', 'Afternoon check', `At ${formatTime(s.afternoonAt)}, one question about what others said they'd send you today. Nothing due, nothing sent.`, true),
    h('label', { class: 'set-row' }, rowInner('🕒', 'Time', 'Each afternoon, on this phone\'s clock'),
      h('input', { type: 'time', class: 'set-time', value: s.afternoonAt, 'aria-label': 'Afternoon check time', data: { action: 'settings-change', field: 'afternoonAt', on: 'change' } })),
  ];
}

function eveningRows(s) {
  if (!eveningOnPhone() || !wrapupOn()) return [];
  if (!s.eveningOn) return [switchRow('eveningOn', '🌙', 'Evening wrap-up', 'Off: nothing comes in the evening.', false)];
  return [
    switchRow('eveningOn', '🌙', 'Evening wrap-up', `At ${formatTime(s.eveningAt)}, what's waiting for you: drafts, updates, answers. Nothing waiting, nothing sent.`, true),
    h('label', { class: 'set-row' }, rowInner('🕖', 'Time', 'Each evening, on this phone\'s clock'),
      h('input', { type: 'time', class: 'set-time', value: s.eveningAt, 'aria-label': 'Evening wrap-up time', data: { action: 'settings-change', field: 'eveningAt', on: 'change' } })),
  ];
}

function morningRows(s) {
  if (!morningOnPhone()) return [];
  if (!s.morningOn) return [switchRow('morningOn', '🌅', 'Morning summary on the watch', 'Off: nothing comes in the morning.', false)];
  return [
    switchRow('morningOn', '🌅', 'Morning summary on the watch', `At ${formatTime(s.morningAt)} your watch shows what's due today and what's overdue. Nothing due, nothing sent.`, true),
    h('label', { class: 'set-row' }, rowInner('🕘', 'Time', 'Each morning, on this phone\'s clock'),
      h('input', { type: 'time', class: 'set-time', value: s.morningAt, 'aria-label': 'Morning summary time', data: { action: 'settings-change', field: 'morningAt', on: 'change' } })),
  ];
}

function ringRows(s) {
  if (!s.reminders) return [switchRow('reminders', '⏰', 'Task reminders', 'Off: tasks never ring.', false)];
  const exact = exactRemindersAllowed();
  return [
    switchRow('reminders', '⏰', 'Task reminders', 'A task with a day and a time rings then, with Done and Snooze.', true),
    switchRow('remindersHidden', '🔒', 'Hide task text on the lock screen', 'It still rings; the text shows once the phone is unlocked.', s.remindersHidden),
    exact === false
      ? h('div', { class: 'set-row' }, rowInner('🕐', 'Ring on time', 'Not allowed: reminders may come up to 10 minutes late.'),
        h('button', { type: 'button', class: 'btn btn--small', data: { action: 'reminders-exact' } }, 'Allow'))
      : null,
  ];
}

function languagesPage() {
  const s = getSettings();
  const { common, all } = languageGroups([s.listen, s.transcript]);
  const opt = ([code, label]) => h('option', { value: code, selected: code === s.transcript }, label);
  return subpage('Languages',
    h('div', { class: 'card stack' },
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, 'Language you speak - what to listen for'),
        languageSelect({ id: 'set-listen', data: { action: 'settings-change', field: 'listen' } }, s.listen)),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, 'Write the transcript in'),
        h('select', { id: 'set-transcript', data: { action: 'settings-change', field: 'transcript' } },
          h('option', { value: SAME, selected: s.transcript === SAME }, 'Same as the language spoken'),
          h('optgroup', { label: 'Common' }, common.filter(([c]) => c !== 'auto').map(opt)),
          h('optgroup', { label: 'All languages' }, all.map(opt))))),
    h('p', { class: 'muted small' }, s.transcript === SAME
      ? 'The transcript keeps every word in the language it was said.'
      : 'What was said, translated into this language. The summary and tasks follow it.'));
}

export const memoryHere = () => {
  const plan = knownPlan(mulloAccount().user()?.id);
  return Boolean(plan?.teach || plan?.effects);
};

function namesFields(s) {
  return [
    h('textarea', {
      id: 'set-vocabulary', rows: '8', dir: 'auto',
      placeholder: 'One name or word per line',
      'aria-label': 'Names & words',
      value: s.vocabulary.join('\n'),
      data: { action: 'settings-change', field: 'vocabulary', on: 'change' },
    }),
    h('p', { class: 'muted small' }, `Mixing languages? Put both spellings on one line, the second in brackets. Up to ${MAX_VOCABULARY}. For new transcripts; Re-transcribe older ones.`),
  ];
}

function namesPage() {
  const s = getSettings();
  if (memoryHere()) return memoryPage();
  return subpage('Names & words',
    h('p', { class: 'small' }, 'Names of people, clients and products, one per line. Mullo spells them like this in transcripts, titles and tasks.'),
    ...namesFields(s));
}

function formatInstructionHint(t) {
  if (!t || t.style) return null;
  const lines = instructionLines(templateText(t));
  if (!lines.length) return null;
  return h('p', { class: 'notice notice--info small' },
    `${lines.length === 1 ? `"${lines[0]}" reads like a wish about the whole summary` : 'Some lines read like wishes about the whole summary'}. A line here only names a section. Put how it should read in "How it should read" below.`);
}

function formatForm(t) {
  return h('form', { class: 'card stack', data: { action: 'format-save', id: t?.id ?? '' } },
    h('h2', { class: 'card__title' }, t ? 'Edit format' : 'Make your own'),
    h('label', { class: 'field' },
      h('span', { class: 'field__label' }, 'Name'),
      h('input', { name: 'label', dir: 'auto', maxlength: '40', value: t?.label ?? '', placeholder: 'Name', autocomplete: 'off' })),
    h('label', { class: 'field' },
      h('span', { class: 'field__label' }, 'Sections, one per line'),
      h('textarea', { name: 'text', rows: '6', dir: 'auto', placeholder: 'One section per line', value: t ? templateText(t) : '' })),
    h('p', { class: 'muted small' }, 'After a colon, say what goes in that section, in any language. For example "Decisions: only what we agreed on". Up to 8 sections.'),
    formatInstructionHint(t),
    h('label', { class: 'field' },
      h('span', { class: 'field__label' }, 'How it should read'),
      h('textarea', { name: 'style', rows: '2', dir: 'auto', maxlength: String(STYLE_MAX), placeholder: 'Optional. For example "Short, plain words, only the main point"', value: t?.style ?? '' })),
    h('p', { class: 'muted small' }, 'Length, tone and how much detail to keep, in any language. Your facts and language stay as they are.'),
    h('label', { class: 'row format-tasks' },
      h('input', { type: 'checkbox', name: 'tasks', checked: t ? t.blocks.some((b) => b.kind === 'actions') : true }),
      h('span', null, 'End with a To do list')),
    h('div', { class: 'row' },
      h('button', { type: 'submit', class: 'btn btn--primary' }, 'Save'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'format-cancel' } }, 'Cancel')));
}

function modelGroup() {
  if (!mulloServer()) return null;
  const key = ownAi(ctx.config);
  if (key && picksSummaryModel(key.provider)) return ownSummaryGroup(key);
  if (!key && !mulloAccount().user()) return null;
  if (!mulloAccount().user()) return h('p', { class: 'muted small' }, 'Sign in to choose which AI writes your summaries.');
  const asked = answer('models', () => loadModels(ctx.config.bridgeUrl));
  if (!key && asked.value?.picker !== true) return null;
  const rows = pickerRows(asked.value, { ownGemini: key?.provider === 'gemini' });
  return h('section', { class: 'set-group' },
    h('h2', { class: 'set-group__title' }, 'AI model'),
    h('p', { class: 'muted small' }, 'Writes the summary, tasks, Ask answers and drafts.'),
    asked.error ? h('p', { class: 'notice notice--alert' }, asked.error.message) : null,
    h('div', { class: 'set-list' }, rows.map((m) => h('button', {
      type: 'button', class: ['set-row', 'set-choice', m.current && 'is-selected', !m.allowed && 'is-locked'],
      'aria-pressed': String(m.current), data: { action: 'model-pick', id: m.id, allowed: m.allowed ? '1' : '', tier: m.tier },
    },
    h('span', { class: 'set-row__text' },
      h('span', { class: 'set-row__title' }, m.label,
        m.badge === 'recommended' ? h('span', { class: 'badge badge--model' }, 'Recommended') : null,
        m.badge === 'new' ? h('span', { class: 'badge badge--model' }, 'New') : null,
        m.tier === 'max' ? h('span', { class: 'badge badge--max' }, 'MAX') : null),
      m.line ? h('span', { class: 'set-row__sub' }, m.line) : null),
    h('span', { class: 'set-choice__mark', 'aria-hidden': 'true' }, m.current ? '✓' : (m.allowed ? '' : '🔒'))))),
    openaiQuestion(rows));
}

let summaryPicking = null;
function ownSummaryGroup(key) {
  const biller = PROVIDER_BILLER[key.provider];
  if (!mulloAccount().user()) return h('p', { class: 'muted small' }, 'Sign in to choose which model your key writes summaries with.');
  const asked = answer('own-summary-models', () => ownSummaryModels());
  const current = key.summary?.id ?? '';
  const row = (id, label, line) => h('button', {
    type: 'button', class: ['set-row', 'set-choice', id === current && 'is-selected'], disabled: Boolean(summaryPicking),
    'aria-pressed': String(id === current), data: { action: 'own-summary-pick', id, label },
  },
  h('span', { class: 'set-row__text' }, h('span', { class: 'set-row__title' }, label), line ? h('span', { class: 'set-row__sub' }, line) : null),
  h('span', { class: 'set-choice__mark', 'aria-hidden': 'true' }, summaryPicking === id ? '…' : id === current ? '✓' : ''));
  const trying = summaryPicking === null ? null
    : summaryPicking ? `Trying ${asked.value?.models.find((m) => m.id === summaryPicking)?.label ?? summaryPicking} on a short test note. This takes a few seconds…`
      : 'Switching back to Mullo\'s choice…';
  return h('section', { class: 'set-group', data: { say: trying } },
    h('h2', { class: 'set-group__title' }, 'AI model'),
    h('p', { class: 'muted small' }, `Writes the summary, tasks, Ask answers and drafts, on your own ${PROVIDER_LABEL[key.provider]} key: ${biller} bills you. A model you pick is first tried on a short made-up note (a fraction of a cent).`),
    trying ? h('p', { class: 'notice notice--info' }, trying) : null,
    asked.error ? h('p', { class: 'notice notice--alert' }, asked.error.message) : null,
    !asked.done ? h('p', { class: 'muted small' }, 'Asking your key which models it can use…') : null,
    asked.value
      ? h('div', { class: 'set-list' },
        row('', 'Mullo\'s choice', SUMMARY_DEFAULT_LABEL[key.provider]),
        asked.value.models.map((m) => row(m.id, m.label, null)))
      : null);
}

let openaiAsking = null;
function openaiQuestion(rows) {
  const m = rows.find((r) => r.id === openaiAsking);
  if (!m) return null;
  return h('div', { class: 'notice stack' },
    h('p', null, `${m.label} is made by OpenAI. With it, the text of your notes goes to OpenAI to write summaries, tasks, Ask answers and drafts, on OpenAI's paid service: it isn't kept there or used to train their models. Your recordings are still transcribed by Google.`),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--small', data: { action: 'model-openai-yes', id: m.id } }, `Use ${m.label}`),
      h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'model-openai-no' } }, 'Cancel')));
}

function summariesPage() {
  const s = getSettings();
  const own = customFormats();
  const editing = formatEditing === 'new' ? null : own.find((t) => t.id === formatEditing);
  return subpage('Summaries',
    modelGroup(),
    h('p', { class: 'muted small' }, 'How new recordings are summarised. You can change it on any recording later.'),
    choiceList('template', allFormats().map((t) => [t.id, t.label, t.blocks.map((b) => b.heading).join(' · ')]), s.template),
    group('Short notes',
      switchRow('shortNotesOwnWords', '🗣️', 'Short notes in your words', s.shortNotesOwnWords
        ? 'Short notes keep what you said, lightly cleaned, with a title and to-dos. Turn off for the usual summary.'
        : 'Off: short notes get the usual summary. On, they keep what you said, lightly cleaned, with a title and to-dos.', s.shortNotesOwnWords)),
    own.length
      ? h('section', { class: 'set-group' },
        h('h2', { class: 'set-group__title' }, 'Your own formats'),
        h('div', { class: 'set-list' }, own.map((t) => h('div', { class: 'set-row storage-row' },
          h('span', { class: 'set-row__text' }, userText('span', t.label, { class: 'set-row__title' })),
          formatDeleting === t.id
            ? h('span', { class: 'row' },
              h('button', { type: 'button', class: 'btn btn--small btn--danger', data: { action: 'format-delete', id: t.id } }, 'Delete'),
              h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'format-cancel' } }, 'Keep'))
            : h('span', { class: 'row' },
              h('button', { type: 'button', class: 'btn btn--small', data: { action: 'format-edit', id: t.id } }, 'Edit'),
              h('button', { type: 'button', class: 'btn btn--small btn--ghost', 'aria-label': `Delete ${t.label}`, data: { action: 'format-delete-ask', id: t.id } }, 'Delete'))))))
      : null,
    formatEditing
      ? formatForm(editing)
      : own.length < MAX_CUSTOM_TEMPLATES
        ? h('button', { type: 'button', class: 'btn', data: { action: 'format-new' } }, '+ Make your own format')
        : null);
}

const KEEP_AUDIO_CHOICES = [
  ['keep', 'Keep it', 'Play it back and re-transcribe it any time.'],
  ['notes', 'Delete once the notes are made', 'As soon as the transcript, summary and tasks are ready.'],
  ['7', 'Delete after 7 days', 'Counted from the day you recorded it.'],
  ['30', 'Delete after 30 days', 'Counted from the day you recorded it.'],
];
const KEEP_AUDIO_LABEL = { keep: 'Kept', notes: 'Deleted once the notes are made', 7: 'Deleted after 7 days', 30: 'Deleted after 30 days' };
const SERVER_KEEP_CHOICES = [
  ['collected', 'Until one of my devices has it', 'Deleted once one of your devices has it, an hour at most.'],
  ['1h', '1 hour'],
  ['6h', '6 hours'],
  ['24h', '24 hours', 'The most time to collect it after a long loss of signal.'],
];
const SERVER_KEEP_LABEL = { collected: 'Until one of your devices has it', '1h': '1 hour', '6h': '6 hours', '24h': '24 hours' };
let keepConfirm = null;

async function keepAudioPage() {
  const s = getSettings();
  const report = await loadKeepReport();
  const asking = keepConfirm && keepConfirm !== s.keepAudio ? keepConfirm : null;
  const label = KEEP_AUDIO_CHOICES.find(([v]) => v === asking)?.[1];
  return subpage('Keep recordings',
    h('p', { class: 'muted small' }, 'What happens to the audio once the notes are made. The transcript, summary and tasks always stay.'),
    h('div', { class: 'set-list' }, KEEP_AUDIO_CHOICES.map(([value, title, sub]) =>
      h('button', {
        type: 'button', class: ['set-row', 'set-choice', value === s.keepAudio && 'is-selected'],
        'aria-pressed': String(value === s.keepAudio), data: { action: 'keep-audio-pick', value },
      },
      h('span', { class: 'set-row__text' }, h('span', { class: 'set-row__title' }, title), h('span', { class: 'set-row__sub' }, sub)),
      h('span', { class: 'set-choice__mark', 'aria-hidden': 'true' }, value === s.keepAudio ? '✓' : '')))),
    asking
      ? h('div', { class: 'card stack' },
        h('h2', { class: 'card__title' }, `${label}?`),
        h('p', { class: 'muted small' }, `This deletes the audio of ${report[asking]} recording${report[asking] === 1 ? '' : 's'} now, on this phone and in your account, for good. You can't undo it.`),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn btn--danger', data: { action: 'keep-audio-yes', value: asking } }, 'Yes, delete it'),
          h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'keep-audio-cancel' } }, 'Cancel')))
      : null,
    h('p', { class: 'muted small' }, 'Deleted audio is gone for good, from this phone and your account: no playback, no re-transcribing. Other devices keep audio they already downloaded until you choose the same there.'));
}

function serverKeepPage() {
  const s = getSettings();
  return subpage('Mullo\'s server',
    h('p', { class: 'muted small' }, 'Your recording passes through Mullo\'s server, which deletes the audio once the transcript is written. The transcript, and the summary written from it, wait there for your phone to collect them. How long:'),
    choiceList('serverKeep', SERVER_KEEP_CHOICES, s.serverKeep),
    h('p', { class: 'muted small' }, 'Shorter is more private. If the transcript is gone before your phone collects it, the recording is sent again and uses minutes again.'));
}

const MB = (bytes) => Math.round((Number(bytes) || 0) / 1_000_000);
const onPhoneNow = () => answer('on-phone', () => onPhoneStatus(getSettings().listen)).value ?? null;
function onPhoneSubtitle() {
  const st = onPhoneNow();
  if (!st?.on) return 'Off';
  if (st.state === 'ready') return getSettings().transcriptOnly ? 'On, transcript only' : 'On';
  if (st.state === 'downloading') return st.total ? `Downloading, ${MB(st.got)} of ${MB(st.total)} MB` : 'Downloading';
  if (st.state === 'language') return 'On, not for this language';
  return st.state === 'failed' ? 'Download stopped' : 'Waiting for Wi-Fi to download';
}

function onPhoneAllowed() {
  if (mulloServer() && textKey(ownKeys(ctx.config))) return true;
  const p = currentPlan();
  return Boolean(p?.active && ['trial', 'pro', 'free', 'max'].includes(p.plan));
}

const onPhoneSwitch = (st, status, allowed) => h('div', { class: 'set-list' },
  h('label', { class: 'set-row' }, rowInner('📱', 'Transcribe on this phone', status ?? (allowed ? 'Off' : 'Free: transcript only')),
    h('input', {
      type: 'checkbox', role: 'switch', class: 'switch', checked: Boolean(st.on), 'aria-label': 'Transcribe on this phone',
      data: { action: 'on-phone-toggle', free: allowed ? null : '1' },
    })),
  transcriptOnlyRow(st, allowed));

function transcriptOnlyRow(st, allowed) {
  const on = Boolean(st.on);
  const ticked = on && getSettings().transcriptOnly;
  const fixed = ticked && !allowed;
  const sub = !on ? 'Turn on Transcribe on this phone first.' : fixed ? 'Free plan: transcript only.' : 'No AI: no summary, no tasks.';
  return h('label', { class: 'set-row' }, rowInner('📝', 'Transcript only', sub),
    h('input', {
      type: 'checkbox', role: 'switch', class: 'switch', checked: ticked, 'aria-label': 'Transcript only',
      disabled: !on || fixed, data: { action: 'settings-toggle', field: 'transcriptOnly' },
    }));
}

const transcriptOnlyLines = (st) => (st.on && getSettings().transcriptOnly
  ? h('ul', { class: 'muted small' },
    ['Nothing from these notes goes to an AI.', "Each note has a Send to Mullo's server for a summary button.", 'Ask leaves them out. Search still finds them.']
      .map((t) => h('li', null, t)))
  : null);

let onPhoneTimer = null;
let onPhoneRemoving = false;
function onPhonePage() {
  const st = onPhoneNow();
  const s = getSettings();
  if (!st) return subpage('Transcribe on this phone', h('p', { class: 'muted small' }, onPhoneAvailable() ? 'Checking…' : 'Not in this version of the app.'));
  const apple = st.engine === 'apple';
  const allowed = onPhoneAllowed();
  clearTimeout(onPhoneTimer);
  if (st.on && ['waiting', 'downloading'].includes(st.state)) {
    onPhoneTimer = setTimeout(() => { if (parseRoute(location.hash).params.section === 'on-phone') { askAgain('on-phone'); ctx.refresh(); } }, 3000);
  }
  const listen = s.listen;
  const fits = listen && listen !== AUTO && (st.languages ?? []).includes(String(listen).split('-')[0]);
  const status = !st.on ? null
    : st.state === 'ready' ? 'Ready on this phone.'
      : st.state === 'downloading' ? (st.total ? `Downloading: ${MB(st.got)} of ${MB(st.total)} MB.` : 'Downloading.')
        : st.state === 'failed' ? (st.error ?? 'The download stopped. It tries again on Wi-Fi.')
          : st.state === 'language' ? 'On, but not for your language.'
            : 'Waiting for Wi-Fi to download.';
  const elsewhere = st.on && !fits
    ? h('p', { class: 'notice' }, listen === AUTO || !listen ? 'Recordings on Auto aren\'t transcribed while this is on. Pick a language in Languages.'
      : `Recordings in ${englishName(listen) ?? listen} aren't transcribed while this is on.`)
    : null;
  const lead = h('p', null, st.on && s.transcriptOnly ? 'Your voice stays on your phone. Nothing goes to an AI.' : 'Your voice stays on your phone. Only the text goes to Mullo\'s AI.');
  const lines = (...items) => h('ul', { class: 'muted small' }, items.filter(Boolean).map((t) => h('li', null, t)));
  if (apple) {
    return subpage('Transcribe on this phone', lead,
      st.supported ? onPhoneSwitch(st, status, allowed) : h('p', { class: 'notice' }, 'Needs iOS 26 or later.'),
      transcriptOnlyLines(st),
      elsewhere,
      lines('Only in your Languages setting. Other languages and mixed ones aren\'t transcribed.', 'No speaker labels.',
        'Waits when the battery is under 15% or the phone is hot.', 'Watch notes are transcribed when you open Mullo.'));
  }
  const remove = !st.on && st.downloaded
    ? (onPhoneRemoving
      ? h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--danger', data: { action: 'on-phone-remove' } }, 'Yes, remove it'),
        h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'on-phone-remove-cancel' } }, 'Keep it'))
      : h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'on-phone-remove-ask' } }, `Remove download (${MB(st.total)} MB)`))
    : null;
  return subpage('Transcribe on this phone', lead,
    st.supported ? onPhoneSwitch(st, status, allowed) : h('p', { class: 'notice' }, 'Needs a phone with 6 GB of memory or more.'),
    transcriptOnlyLines(st),
    elsewhere,
    lines('English and 24 other European languages, in your Languages setting. Other languages and mixed ones aren\'t transcribed.',
      'No speaker labels.', 'Waits when the battery is under 15% or the phone is hot.', 'Turning it on downloads 670 MB, on Wi-Fi.'),
    remove);
}

function appearancePage() {
  const s = getSettings();
  return subpage('Appearance',
    choiceList('appearance', [['system', 'Match system', 'Follows your phone'], ['dark', 'Dark'], ['light', 'Light']], s.appearance));
}

export { isAdminHere, linkRow, group, answer, choiceList, rowInner, subpage, loadMe, live, busy, askAgain };

function versionLine() {
  const app = appBuild();
  return app ? h('p', { class: 'set-version' }, `- Mullo · ${inAndroidApp() ? 'Android' : 'iPhone'} ${app} -`) : null;
}

function freeButton(key, label, confirmLabel) {
  return storageConfirm === key
    ? h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--danger', data: { action: 'storage-free', what: key } }, confirmLabel),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'storage-cancel' } }, 'Cancel'))
    : h('button', { type: 'button', class: 'btn', data: { action: 'storage-ask', what: key } }, label);
}

function storageRow(i, today) {
  let control;
  if (!i.removable) control = h('span', { class: 'muted small' }, 'Not transcribed yet');
  else if (storageConfirm === i.id) {
    control = h('span', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--small btn--danger', data: { action: 'storage-free', what: 'one', id: i.id } }, 'Remove'),
      h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'storage-cancel' } }, 'Keep'));
  } else {
    control = h('button', {
      type: 'button', class: 'btn btn--small', 'aria-label': 'Remove the audio, keep the words',
      data: { action: 'storage-ask', what: i.id },
    }, 'Remove audio');
  }
  return h('div', { class: 'set-row storage-row' },
    h('span', { class: 'set-row__text' },
      userText('span', i.title, { class: 'set-row__title' }),
      h('span', { class: 'set-row__sub' }, `${relativeDay(localDate(new Date(i.recorded_at)), today)} · ${timeOfDay(i.recorded_at)} · ${formatBytes(i.bytes)}`)),
    control);
}

async function storagePage() {
  const r = await loadStorage();
  const today = localDate();
  return subpage('Storage',
    h('section', { class: 'usage' },
      h('h2', { class: 'usage__title' }, 'On this phone'),
      h('div', { class: 'usage__tiles' },
        h('div', { class: 'usage__tile' }, h('span', { class: 'usage__label' }, 'Mullo uses'), h('span', { class: 'usage__value' }, r.usage != null ? formatBytes(r.usage) : '-')),
        h('div', { class: 'usage__tile' }, h('span', { class: 'usage__label' }, `Audio of ${r.audio.count} recordings`), h('span', { class: 'usage__value' }, formatBytes(r.audio.bytes)))),
      h('p', { class: 'usage__foot' }, cloudStatus().state === 'mine'
        ? 'Removing audio here frees space on this phone. Your account keeps its copy.'
        : 'Saved on this phone only. Sign in to copy them into your account.')),

    r.deleted.count
      ? h('div', { class: 'card stack' },
        h('h2', { class: 'card__title' }, `Audio of deleted recordings · ${formatBytes(r.deleted.bytes)}`),
        h('p', { class: 'muted small' }, 'Kept so a restored recording comes back with its audio. Freeing it deletes that audio for good.'),
        freeButton('deleted', `Free up ${formatBytes(r.deleted.bytes)}`, 'Yes, delete it for good'))
      : null,

    r.old.count
      ? h('div', { class: 'card stack' },
        h('h2', { class: 'card__title' }, `Older than ${OLD_AFTER_DAYS} days · ${formatBytes(r.old.bytes)}`),
        h('p', { class: 'muted small' }, `The audio of ${r.old.count} transcribed recordings. Their transcripts, summaries and tasks stay; you just can't play them or re-transcribe.`),
        freeButton('old', 'Remove their audio', `Yes, remove ${r.old.count}`))
      : null,

    r.items.length
      ? h('section', { class: 'set-group' },
        h('h2', { class: 'set-group__title' }, 'Biggest first'),
        h('div', { class: 'set-list' }, r.items.slice(0, 30).map((i) => storageRow(i, today))))
      : h('p', { class: 'muted small' }, 'No audio stored.'),
    h('p', { class: 'muted small' }, 'Removing audio keeps the transcript, summary and tasks. It is logged in Activity.'));
}

const mulloAiHere = () => Boolean(knownPlan(mulloAccount().user()?.id)?.effects);

const MULLO_AI_OWN_KEY = 'Runs on Mullo’s plan, not your own AI key';
const ownKeyHere = () => ownKeyThinks(ctx.config);
export function mulloAiRowLine(s, { ownKey = ownKeyHere() } = {}) {
  if (ownKey) return MULLO_AI_OWN_KEY;
  return s.effectsOn ? NOTES_ON : 'Off';
}

const NOTES_ON = 'Connects your notes';
const WHILE_OFF = 'Off while “Connects your notes” is off';

export function mulloAiPage({ ownKey = ownKeyHere() } = {}) {
  const s = getSettings();
  return subpage('Mullo AI',
    h('p', { class: 'small' }, 'When a note is finished, Mullo AI links it to your earlier notes and tasks. Summaries don’t depend on these switches.'),
    ownKey ? h('p', { class: 'muted small' }, `${MULLO_AI_OWN_KEY}.`) : null,
    group(null,
      switchRow('effectsOn', '🔗', NOTES_ON,
        s.effectsOn ? 'Follow-ups, tasks to close, repeats, what it learns, answers' : 'Off: each note stands alone. Summaries and Ask still work', s.effectsOn),
      switchRow('effectsAnswers', '💬', 'Answers questions in your notes',
        !s.effectsOn ? WHILE_OFF : s.effectsAnswers ? 'Each answer counts as one Ask question' : 'Off: questions wait on their note',
        s.effectsAnswers, { disabled: !s.effectsOn }),
      switchRow('effectsAutoClose', '✅', 'Closes tasks it’s sure of',
        !s.effectsOn ? WHILE_OFF : s.effectsAutoClose ? 'Only tasks it’s sure of close by themselves, each with Undo' : 'Off: every close waits for your tap',
        s.effectsAutoClose, { disabled: !s.effectsOn }),
      switchRow('memoryKeep', '🧠', 'Keeps your Memory up to date',
        !s.effectsOn ? WHILE_OFF
          : !s.learn ? 'Off while “Mullo learns from your corrections” is off'
            : s.memoryKeep ? 'What a note teaches goes in by itself, each with Undo on its note' : 'Off: what a note teaches waits for your Keep',
        s.memoryKeep, { disabled: !s.effectsOn || !s.learn })),
    group(null,
      memoryHere() ? linkRow('#/settings/memory', '🧠', ['Memory ', h('span', { class: 'chip set-beta' }, 'Beta')], 'What Mullo knows about you') : null,
      teachHere() ? linkRow('#/settings/teach', '🎓', ['Teach Mullo ', h('span', { class: 'chip set-beta' }, 'Beta')], 'Fix a word once, Mullo learns it') : null));
}

const teachHere = () => Boolean(knownPlan(mulloAccount().user()?.id)?.teach);
export function teachPage() {
  const s = getSettings();
  return subpage(['Teach Mullo ', h('span', { class: 'chip' }, 'Beta')],
    h('p', { class: 'small' }, 'On a note, open Teach Mullo and say what’s wrong in your own words, like “Sam, not Pam”. A name is fixed at once. Anything else comes back as changes you tick and Apply, all undone with one Undo in Activity.'),
    h('p', { class: 'muted small' }, 'After you fix a word, Mullo offers to remember it, so the next transcripts spell it right.'),
    group(null,
      switchRow('learn', '🧠', 'Mullo learns from your corrections',
        s.learn ? 'What you teach goes into Memory, which summaries and Ask read' : 'Off: nothing is learned', s.learn),
      memoryHere() ? linkRow('#/settings/memory', '📖', 'Memory', 'What it learned, with every change') : null));
}

const PAGES = { 'mullo-ai': () => (mulloAiHere() ? mulloAiPage() : hub()), teach: () => (teachHere() ? teachPage() : hub()), account: accountPage, 'mullo-account': mulloAccountPage, subscription: subscriptionPage, languages: languagesPage, names: namesPage, memory: () => (memoryHere() ? memoryPage() : namesPage()), 'memory-import': () => (memoryHere() ? memoryImportPage() : namesPage()), 'memory-build': () => (memoryHere() ? memoryBuildPage() : namesPage()), 'memory-history': () => (memoryHere() ? memoryHistoryPage() : namesPage()), summaries: summariesPage, appearance: appearancePage, 'keep-audio': keepAudioPage, 'server-keep': serverKeepPage, 'on-phone': onPhonePage, tasks: tasksPage, notifications: notificationsPage, developers: developersPage, ai: developersPage, storage: storagePage, connections: connectionsPage, 'claude-requests': claudeRequestsPage, google: () => googlePage(),
  'google-calendar': () => googlePage('calendar'), 'google-tasks': () => googlePage('tasks'), report: reportPage };

export async function render({ section } = {}) {
  if (section !== 'storage') storageConfirm = null;
  if (section !== 'keep-audio') keepConfirm = null;
  if (section !== 'account') { signIn.confirmOut = false; signIn.confirmDelete = false; }
  if (section !== 'mullo-account') mulloIn.confirmOut = false;
  if (section !== 'summaries') { formatEditing = null; formatDeleting = null; }
  leaveConnections(section);
  leaveReport(section);
  leaveMemory(section);
  if (adminKit) adminKit.leave(section);
  const who = `${account().user()?.id ?? ''}|${mulloAccount().user()?.id ?? ''}`;
  if (who !== liveUser) { live.clear(); liveUser = who; }
  if (section !== liveSection) { askAgain(); liveSection = section; }
  const admin = await loadAdmin();
  if (String(section ?? '').startsWith('admin-')) {
    return admin ? admin.page(section) ?? hub() : subpage('Admin', h('p', { class: 'muted small' }, 'Admins only.'));
  }
  if (PAGES[section]) return frame(hubGroups(), await PAGES[section](), section);
  const page = await hub();
  return frame(groupsIn(page), page, null);
}

const planHere = () => account().on || ctx.config?.aiPlan === 'pro';

function marked(id, node) {
  const el = Array.isArray(node) ? node.find((n) => n?.classList?.contains('set-group')) : node;
  if (el) el.dataset.group = id;
  return node;
}

const groupsIn = (page) => [...page.querySelectorAll('[data-group]')]
  .map((el) => ({ id: el.dataset.group, title: el.querySelector('.set-group__title')?.textContent ?? '' }));

function hubGroups() {
  return [
    planHere() && ['plan', 'Your plan'],
    ['rec', 'Recording & transcription'],
    ['tasks', 'Tasks'],
    mulloAiHere() && ['ai', 'Mullo AI'],
    pushOnPhone() && ['notify', 'Notifications'],
    ['conn', 'Connections'],
    ['priv', 'Privacy & data'],
    ['disp', 'Display'],
    ['help', 'Help'],
    ['dev', 'Developers'],
    adminKit && isAdminHere() && adminKit.rows() && ['admin', 'Admin'],
  ].filter(Boolean).map(([id, title]) => ({ id, title }));
}

export const actions = {
  'settings-change'(el) {
    const field = el.dataset.field;
    const value = field === 'vocabulary' ? parseVocabulary(el.value) : el.value;
    updateSettings({ [field]: value });
    ctx.toast(field === 'vocabulary' ? `Saved ${value.length} names & words`
      : 'Saved');
    if (field === 'transcript' || field === 'vocabulary' || field === 'morningAt' || field === 'eveningAt' || field === 'afternoonAt') ctx.refresh({ force: true });
  },
  'settings-toggle'(el) {
    updateSettings({ [el.dataset.field]: el.checked, ...(el.dataset.field === 'shortNotesOwnWords' ? { shortNotesOwnWordsSet: true } : {}) });
    if (['reminders', 'morningOn', 'eveningOn', 'afternoonOn', 'autoDrafts', 'transcriptOnly', 'shortNotesOwnWords', 'pushReady', 'pushTitle', 'learn', 'effectsOn', 'effectsAnswers', 'effectsAutoClose', 'effectsLearnAuto', 'memoryKeep', 'memoryClaude'].includes(el.dataset.field)) ctx.refresh({ force: true });
    if (el.dataset.field === 'pushReady' || el.dataset.field === 'pushTitle') syncPush();
  },
  async 'on-phone-toggle'(el) {
    const on = el.checked;
    if (on && el.dataset.free) updateSettings({ transcriptOnly: true });
    el.disabled = true;
    try { await setOnPhone(on, getSettings().listen); } finally { el.disabled = false; }
    switchesSoon(0);
    onPhoneRemoving = false;
    askAgain('on-phone');
    ctx.refresh({ force: true });
    resumeWaiting({ all: !on }).catch((err) => ctx.toast(err.message));
  },
  'on-phone-remove-ask'() { onPhoneRemoving = true; ctx.refresh({ force: true }); },
  'on-phone-remove-cancel'() { onPhoneRemoving = false; ctx.refresh({ force: true }); },
  async 'on-phone-remove'() {
    onPhoneRemoving = false;
    await removeOnPhone();
    askAgain('on-phone');
    ctx.refresh({ force: true });
  },
  async 'model-pick'(el) {
    if (!el.dataset.allowed) { ctx.toast(lockedWords(el.dataset.tier)); return; }
    const openai = isOpenAI(el.dataset.id);
    if (openai && !openaiAgreed(mulloAccount().user()?.id)) { openaiAsking = el.dataset.id; ctx.refresh({ force: true }); return; }
    openaiAsking = null;
    try {
      await pickModel(ctx.config.bridgeUrl, el.dataset.id, openai);
      askAgain('models');
      ctx.refresh({ force: true });
    } catch (err) { ctx.toast(err.message, { error: true }); }
  },
  async 'model-openai-yes'(el) {
    try {
      await pickModel(ctx.config.bridgeUrl, el.dataset.id, true);
      agreeToOpenAI(mulloAccount().user()?.id);
      openaiAsking = null;
      askAgain('models');
      ctx.refresh({ force: true });
    } catch (err) { ctx.toast(err.message, { error: true }); }
  },
  'model-openai-no'() { openaiAsking = null; ctx.refresh({ force: true }); },
  async 'own-summary-pick'(el) {
    const own = ownAi(ctx.config);
    const id = el.dataset.id || null;
    if (!own || summaryPicking || (own.summary?.id ?? null) === id) return;
    summaryPicking = id ?? '';
    ctx.refresh({ force: true });
    try {
      const body = await ownSummaryModels(id);
      const problem = keepOwnAi({ sealed: body.sealed, provider: own.provider, hint: own.hint, job: own.job, transcribe: own.transcribe, summary: id ? { id, label: el.dataset.label } : null });
      if (problem) throw new Error(problem);
      ctx.toast(`Summaries with ${id ? el.dataset.label : 'Mullo\'s choice'} - restarting Mullo`);
      setTimeout(() => location.reload(), 600);
    } catch (err) {
      summaryPicking = null;
      ctx.toast(err.message, { error: true });
      ctx.refresh({ force: true });
    }
  },
  'format-new'() { formatEditing = 'new'; formatDeleting = null; ctx.refresh({ force: true }); },
  'format-edit'(el) { formatEditing = el.dataset.id; formatDeleting = null; ctx.refresh({ force: true }); },
  'format-cancel'() { formatEditing = null; formatDeleting = null; ctx.refresh({ force: true }); },
  'format-delete-ask'(el) { formatDeleting = el.dataset.id; ctx.refresh({ force: true }); },
  'format-save'(form) {
    const res = saveFormat({
      id: form.dataset.id || null,
      label: form.elements.label.value,
      text: form.elements.text.value,
      withTasks: form.elements.tasks.checked,
      style: form.elements.style?.value ?? '',
    });
    if (!res.ok) { ctx.toast(res.error, { error: true }); return; }
    formatEditing = !res.template.style && instructionLines(templateText(res.template)).length ? res.template.id : null;
    ctx.toast(`Saved "${res.template.label}" - pick it above, or on any recording`);
    ctx.refresh({ force: true });
  },
  'format-delete'(el) {
    deleteFormat(el.dataset.id);
    formatDeleting = null;
    ctx.toast('Format deleted');
    ctx.refresh({ force: true });
  },
  async 'keep-audio-pick'(el) {
    const { value } = el.dataset;
    const report = await loadKeepReport();
    if (value !== getSettings().keepAudio && report[value] > 0) keepConfirm = value;
    else { keepConfirm = null; updateSettings({ keepAudio: value }); }
    ctx.refresh({ force: true });
  },
  'keep-audio-cancel'() { keepConfirm = null; ctx.refresh({ force: true }); },
  async 'keep-audio-yes'(el) {
    keepConfirm = null;
    el.disabled = true;
    updateSettings({ keepAudio: el.dataset.value });
    const res = await expireAudio();
    if (res.count) ctx.toast(`Deleted the audio of ${res.count} recording${res.count === 1 ? '' : 's'}`);
    ctx.refresh({ force: true });
  },
  'storage-ask'(el) { storageConfirm = el.dataset.what; ctx.refresh({ force: true }); },
  'storage-cancel'() { storageConfirm = null; ctx.refresh({ force: true }); },
  async 'storage-free'(el) {
    const { what, id } = el.dataset;
    storageConfirm = null;
    el.disabled = true;
    if (what === 'deleted') {
      const res = await freeDeletedAudio();
      ctx.toast(`Freed ${formatBytes(res.bytes)}`);
    } else if (what === 'old') {
      const { old } = await loadStorage();
      const res = await removeOldAudio(old.ids);
      ctx.toast(`Removed the audio of ${res.count} recordings · ${formatBytes(res.bytes)} freed`);
    } else {
      const res = await removeRecordingAudio(id);
      ctx.toast(res.ok ? `Audio removed · ${formatBytes(res.bytes)} freed` : res.error, { error: !res.ok });
    }
    ctx.refresh({ force: true });
  },

  'settings-pick'(el) {
    const { field, value } = el.dataset;
    const next = updateSettings({ [field]: value });
    if (field === 'appearance') switchTheme(next.appearance, el);
    ctx.refresh({ force: true });
  },
  ...accountActions,
  ...developersActions,
  ...connectionsActions,
  ...reportActions,
  ...memoryActions,
};
