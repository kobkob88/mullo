import { loadConfig } from './config.js';
import { registerActions, installEvents, installEdgeSwipe } from './events.js';
import { installErrorLog, logError } from './core/error-log.js';
import { rememberScreen } from './domain/report.js';
import { HANDOVER_HASH, canExport, exportLibrary, importPending, importLibrary } from './domain/handover.js';
import { connect } from './core/db.js';
import { installAudit, flushAudit, pendingAudit } from './core/audit.js';
import { setSession, accountSession, canReach, landingScreen } from './core/auth.js';
import { createAccount, useAccount, account, useMulloAccount, mulloAccount, mulloSessionStore, redirectPending } from './core/account.js';
import { startCloudSync, syncSoon, syncNow, noteServer, whenSignedIn, agentResultsFor, usePassState, pullWhileOnScreen, syncOnFocus } from './core/cloud-sync.js';
import { on } from './core/bus.js';
import { outbox } from './core/sync.js';
import { pendingLevel } from './core/watchdog.js';
import { createVersionWatch, fetchPublishedVersion } from './core/version.js';
import { useRemoteEngine, useSpeechCheck, useAiGate, useAfterSummary, watchLimitsHere } from './domain/pipeline.js';
import { CONFIRM_LONG_CODE, longHeldToast } from './core/long-note.js';
import { onPhoneAvailable, onPhoneStatus, onPhoneSwitchOn } from './domain/engines/phone.js';
import { autoDraft } from './domain/task-drafts.js';
import { answerWaiting, answerLeftOver, useAnswers } from './domain/answers.js';
import { tidyToday } from './domain/memory.js';
import { useEffects, runEffects, effectsAllowed, retryNotes, catchUpNotes, catchUpSince, reportBackground, leftNotes, byItselfLeft, namesLeft, applyNames, serverPassState } from './domain/effects.js';
import { runAnswerPass, answersToCheck } from './domain/agent-pass.js';
import { knownPlan, rememberPlan, aiOpenFor } from './core/ai-plan.js';
import { legalPending, takeTicked, noteTicked } from './core/legal.js';
import { ownAi, ownStt, transcriptKey, textKey } from './core/own-ai.js';
import { withBrowserServer } from './core/own-server.js';
import { createRemoteEngine } from './domain/engines/remote.js';
import { useChat, canChat, askAboutTag, useNoteSaver } from './domain/chat.js';
import { saveTypedNote, undoTypedNote } from './domain/typed-note.js';
import { useTeach, useTeachReport } from './domain/teach.js';
import { useSummaryVotes } from './domain/summary-votes.js';
import { useVisual, makeVisual, followEdits, visualTester } from './domain/visual-make.js';
import { capsuleModel, drawCapsule, capsuleScrolled } from './ui/capsule.js';
import { useGoogle, googleSoon, googleStatus } from './domain/google.js';
import { useStore, claimQuietly } from './domain/store.js';
import { useFunnel, paywallOpened } from './domain/funnel.js';
import { useSwitches, checkSwitches, switchesSoon } from './domain/switches.js';
import { usePush, syncPush, tellPhones } from './domain/push.js';
import { useClaudeNudge, requestsFor, requestsByNote, closeAnsweredReplies } from './domain/agent.js';
import { resumePending, resumeOffline, upgradeOfflineSummaries, activeJobs, resumeWaiting, anyWaitingForPhone, collectSummaries, settleWork, savedButLine } from './domain/jobs.js';
import { pushStopUpload, pushWatchChoices } from './domain/stop-upload.js';
import { expireAudio } from './domain/storage.js';
import { getRecording, listRecordings, findByWatchId, updateRecording, deleteRecording } from './domain/recordings.js';
import { actionsFor, getAction } from './domain/actions.js';
import { trackImport, importStarted, importDone, lookupNote } from './domain/note-arrival.js';
import { saveCapturedAudio, needsAudio, addAudioTo, existingWatchNote, inboxEntryFields } from './domain/capture.js';
import { useAccountInbox, collectAccountInbox } from './domain/account-inbox.js';
import { drainWatchInbox, fromPhone, watchBattery, watchNotesWorking, heldUploadIds } from './capture/watch-inbox.js';
import { checkSpeech } from './capture/silence.js';
import { timeOfDay } from './core/dates.js';
import { photoFor } from './core/profile-photo.js';
import { parseRoute, navTab, noteRoute, takeScrollRestore, previousHash, needsLibraryBelow, renameRoute } from './ui/router.js';
import { setContext } from './ui/context.js';
import { toast, hideToastOnScroll, hideToastOnDrag, actions as toastActions } from './ui/toast.js';
import { measure, play, pinPoint, holdPin, depth, calm, flyHome, land, flying, adminPageHash } from './ui/motion.js';
import { beforeRedraw, afterRedraw, onKey, skipToContent } from './ui/a11y.js';
import { legalUpdateCard, actions as legalActions } from './ui/legal-update.js';
import { aiConsentCard, actions as consentActions } from './ui/ai-consent.js';
import { aiConsented, askingNow, recipientsFor } from './core/ai-consent.js';
import { actions as taskDraftActions } from './ui/task-draft.js';
import { actions as calendarMenuActions } from './ui/calendar-menu.js';
import { actions as tagSheetActions } from './ui/tag-sheet.js';
import { drawSideTags, drag as noteDrag, tagKey, newTagKey, leaveNewTag, askTagWords, followedTag, navClicked, actions as sideTagActions } from './ui/side-tags.js';
import { onBack, leaveLayers, onNextBack } from './ui/back-layer.js';
import { swipeBack } from './ui/swipe-back.js';
import { isIphoneApp } from './core/edge-swipe.js';
import { saveDrafts, restoreDrafts, noteDraft } from './ui/drafts.js';
import { h } from './ui/dom.js';
import { emptyState } from './ui/components.js';
import { setMood } from './ui/mascot.js';
import { appMood, noteJobDone, noteOpened } from './ui/mood.js';
import * as library from './ui/panels/library.js';
import * as record from './ui/panels/record.js';
import * as recording from './ui/panels/recording.js';
import * as tasks from './ui/panels/tasks.js';
import * as search from './ui/panels/search.js';
import * as activity from './ui/panels/activity.js';
import * as settings from './ui/panels/settings.js';
import * as welcome from './ui/panels/welcome.js';
import * as dictate from './ui/panels/dictate.js';
import { dictateAvailable, onDictate, provideDictateContext } from './core/dictate-bridge.js';
import { shouldWelcome, mayWelcomeOn, isDone, leaveBy, moveGate } from './domain/onboarding.js';
import { applyTheme } from './ui/theme.js';
import { applyRail, railKey, actions as railActions } from './ui/rail.js';
import { afterDraw, placeNavPill, takeCascade, rollCounts } from './ui/flourish.js';
import { afterShow, closeSettings, drawDot, profileKey, settingsKey, actions as profileActions } from './ui/profile-menu.js';
import { framedHash, afterFrame, actions as frameActions } from './ui/settings/frame.js';
import { applyListWidth } from './ui/split-drag.js';
import { getSettings, transcriptTarget } from './core/settings.js';
import { pushAiPrefs, googleAnswer, storeAnswer, recordingInProgress, keepScreenOnAgain, sendWatchReply, watchHere, eveningOnPhone, afternoonOnPhone, watchThreadsOnPhone } from './core/native.js';
import { saveAudio } from './core/save-audio.js';
import { watchIdOf } from './domain/effects-result.js';
import { phoneNotesForWatch } from './domain/watch-phone-notes.js';
import { replyForNote, claudeReplyFor, readyLine, asksForNote, saidFor, copyPrint, watchShownStep } from './domain/watch-reply.js';
import { disk } from './core/disk.js';
import { transcriptFor } from './domain/transcripts.js';
import { engineTemplate } from './domain/formats.js';
import { syncReminders, applyReminderTaps, applyNudgeAnswers } from './domain/reminders.js';
import { wrapupOn } from './ui/wrapup.js';

const PANELS = Object.fromEntries(
  [library, record, recording, tasks, search, activity, settings, welcome, dictate].map((p) => [p.screen, p]),
);

const view = () => document.getElementById('view');
let renderToken = 0;
let legalServer = null;
let stale = false;
let currentScreen = null;
let shownHash = null;
let renderQueued = false;
const welcomeMove = moveGate();
const wideQuery = globalThis.matchMedia?.('(min-width: 1200px)') ?? null;
const wideWindow = () => Boolean(wideQuery?.matches);
wideQuery?.addEventListener?.('change', () => refresh({ force: true }));

function textFieldFocused() {
  const el = document.activeElement;
  return Boolean(el && view()?.contains(el) && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'button', 'submit'].includes(el.type))));
}

function audioPlaying() {
  const player = view()?.querySelector('audio.player');
  return Boolean(player && !player.paused);
}

async function render() {
  const token = ++renderToken;
  stale = false;
  const wide = wideWindow();
  let { screen, params } = parseRoute(location.hash, { wide });
  if (!screen) { location.hash = '#/library'; return; }
  if (!canReach(screen)) {
    const landing = landingScreen();
    if (!landing) {
      view().replaceChildren(emptyState('No access', 'Your account has no screens assigned. Ask the owner.'));
      return;
    }
    screen = landing;
    params = {};
  }
  if (screen === 'dictate' && !dictateAvailable()) { location.replace('#/library'); return; }
  if (currentScreen === 'welcome' && screen !== 'welcome') welcome.left();
  if (screen !== 'welcome') welcomeMove.end();
  if (screen === 'welcome' && !welcome.wanted()) {
    if (!welcomeMove.start()) return;
    const out = () => {
      if (leaveBy({ to: '#/library', below: previousHash() }) === 'back') history.back();
      else location.replace('#/library');
    };
    const layers = history.state?.mulloLayer;
    if (layers) {
      onNextBack(out);
      history.go(-layers);
    } else out();
    return;
  }
  if (screen === 'recording') noteOpened(params.id);
  if (screen === 'recording' && location.hash !== shownHash) recording.lookAgain(params.id);
  if (screen === 'library' && params.open) {
    if (canReach('recording')) noteOpened(params.open);
    else params = {};
  }
  let node;
  try {
    node = await PANELS[screen].render({ ...params, wide });
  } catch (err) {
    console.error(err);
    node = emptyState('Something went wrong on this screen', String(err.message ?? err));
  }
  if (token !== renderToken) return;
  const shown = view().querySelector('audio.player');
  if (shown) {
    const fresh = node.querySelector?.('audio.player');
    if (fresh && fresh.src === shown.src) fresh.replaceWith(shown);
  }
  const shownScreen = currentScreen;
  currentScreen = screen;
  const newScreen = location.hash !== shownHash;
  if (newScreen && shownHash !== null && node instanceof Element && !calm()) {
    if (wide && screen === 'library' && shownScreen === 'library') {
      node.querySelector('.lib-split__reader')?.classList.add('view-fade');
    } else if (adminPageHash(shownHash) && adminPageHash(location.hash)) {
      node.querySelector('.adm-main')?.classList.add('view-fade');
    } else if (framedHash(shownHash) && framedHash(location.hash) && node.querySelector('.set-main')) {
      const [from, to] = [depth(shownHash), depth(location.hash)];
      node.querySelector('.set-main').classList.add(to > from ? 'view-push' : to < from ? 'view-pop' : 'view-fade');
    } else {
      const [from, to] = [depth(shownHash), depth(location.hash)];
      node.classList.add(flying() ? 'view-fade' : to > from ? 'view-push' : to < from ? 'view-pop' : 'view-fade');
      if (!flying() && to === from && shownScreen !== screen && TABS.has(screen)) node.classList.add('view-drop');
    }
  }
  if (takeCascade() && node instanceof Element) node.classList.add('is-cascade');
  const leaving = shownHash;
  shownHash = location.hash;
  if (newScreen && screen === 'settings' && params.section === 'subscription') paywallOpened();
  const before = newScreen ? new Map() : measure(view());
  const pin = newScreen ? null : pinPoint(view());
  const user = legalServer && mulloAccount().user();
  const legal = user ? legalPending(knownPlan(user.id)) : null;
  const consent = legal ? null : aiAsk?.();
  const focusBefore = beforeRedraw(view());
  const keptScroll = new Map([...view().querySelectorAll('[data-keep-scroll]')].map((el) => [el.dataset.keepScroll, el.scrollTop]));
  if (newScreen && leaving) keepPage(leaving, [...view().childNodes]);
  view().replaceChildren(...(legal ? [legalUpdateCard(legal, legalServer)] : consent ? [aiConsentCard(consent)] : []), node);
  for (const el of view().querySelectorAll('[data-keep-scroll]')) {
    const y = keptScroll.get(el.dataset.keepScroll);
    if (y) el.scrollTop = y;
  }
  holdPin(view(), pin);
  play(view(), before);
  restoreDrafts(view());
  view().querySelector('[data-scroll-here]')?.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
  for (const link of document.querySelectorAll('[data-nav]')) {
    const active = link.dataset.nav === navTab(screen, params);
    link.classList.toggle('is-active', active);
    if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  placeNavPill();
  const onSearch = screen === 'search' && params?.mode === 'search';
  const mag = document.querySelector('.head-search');
  if (mag) {
    mag.classList.toggle('is-active', onSearch);
    if (onSearch) mag.setAttribute('aria-current', 'page'); else mag.removeAttribute('aria-current');
  }
  const dock = document.getElementById('capsule');
  if (dock) {
    const onNote = screen === 'library' && ((wide && params.open) || Boolean(params?.thread));
    const tag = screen === 'library' || screen === 'actions' ? await askTagWords() : null;
    if (token !== renderToken) return;
    const model = capsuleModel({ screen: onNote ? 'recording' : screen, live: record.liveNow(), undo: record.canUndo(), canAsk: canChat(), noteTabs: recording.noteSheetTabs(), tag });
    drawCapsule(dock, model, record.liveNow);
  }
  const signIn = document.getElementById('head-signin');
  if (signIn) signIn.hidden = !account().on || Boolean(account().user()) || location.hash.startsWith('#/settings/account');
  drawHeadAvatar();
  drawSideTags({ screen, status: tasks.taskStatus() })
    .then(() => { rollCounts(document.getElementById('side-tags'), 'side'); placeNavPill(); }).catch(console.warn);
  updateMood();
  if (screen !== 'record') view().querySelector('[autofocus]')?.focus({ preventScroll: true });
  afterRedraw(view(), focusBefore, { newScreen, first: shownScreen === null });
  const moved = location.hash !== renderedHash;
  renderedHash = location.hash;
  const y = takeScrollRestore();
  if (y != null) window.scrollTo(0, y);
  else if (moved) window.scrollTo(0, 0);
  land(view());
  afterFrame(view(), { screen, section: params?.section ?? null });
  afterShow(view(), { screen });
  afterDraw(view(), { newScreen: shownScreen !== screen });
}
const TABS = new Set(['library', 'actions', 'search']);
let renderedHash = null;

let headAvatarShown = null;
function drawHeadAvatar() {
  const face = document.querySelector('#head-avatar .head-avatar__face');
  if (!face) return;
  const user = account().user();
  const photo = user ? photoFor(user.id) : null;
  const letter = user?.email ? user.email.slice(0, 1).toUpperCase() : null;
  const shown = photo ?? letter;
  if (shown === headAvatarShown) return;
  if (!personFace) personFace = [...face.childNodes];
  headAvatarShown = shown;
  face.replaceChildren(...(photo ? [h('img', { src: photo, alt: '' })] : letter ? [letter] : personFace));
  drawDot();
}
let personFace = null;
on('photo', () => drawHeadAvatar());

const kept = new Map();
const KEEP_PAGES = 6;
function keepPage(hash, nodes) {
  kept.delete(hash);
  kept.set(hash, nodes);
  while (kept.size > KEEP_PAGES) kept.delete(kept.keys().next().value);
}
function showKept(hash) {
  const nodes = kept.get(hash);
  kept.delete(hash);
  if (!nodes) return false;
  for (const n of nodes) n.classList?.remove('view-push', 'view-pop', 'view-fade');
  view().replaceChildren(...nodes);
  shownHash = hash;
  renderedHash = hash;
  const y = takeScrollRestore();
  if (y != null) window.scrollTo(0, y);
  return true;
}

let depthNow = 0;
function historyDepth() {
  const state = history.state;
  if (typeof state?.mulloDepth === 'number') {
    const back = state.mulloDepth < depthNow;
    depthNow = state.mulloDepth;
    return back;
  }
  depthNow += 1;
  history.replaceState({ ...(state ?? {}), mulloDepth: depthNow }, '', location.href);
  return false;
}

async function tidyNoteAddress() {
  const hash = location.hash;
  const asked = /^#\/rec\/([\w-]+)$/.exec(hash)?.[1];
  if (!asked) return;
  const found = await lookupNote(asked);
  if (!found || found.id === asked || location.hash !== hash) return;
  const to = `#/rec/${found.id}`;
  if (previousHash() === to) { history.back(); return; }
  renameRoute(hash, to);
  history.replaceState(history.state, '', to);
  if (shownHash === hash) shownHash = to;
  if (renderedHash === hash) renderedHash = to;
}

async function updateMood() {
  const el = document.querySelector('.mullo-stage--ask .mullo');
  if (!el) return;
  const { mood } = appMood(await listRecordings(), { listening: record.isListening() });
  setMood(el, search.isThinking() ? 'mulling' : mood);
}

function refresh({ force = false } = {}) {
  if (!force && (textFieldFocused() || audioPlaying() || (currentScreen === 'record' && record.isBusy()))) {
    stale = true;
    return;
  }
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => { renderQueued = false; render(); }, 16);
}

function updatePendingBadge() {
  const badge = document.getElementById('pending-badge');
  if (!badge) return;
  const items = [...pendingAudit().map((e) => e.at), ...outbox().map((e) => e.queuedAt)].sort();
  const level = pendingLevel(items[0]);
  badge.hidden = !items.length && navigator.onLine;
  badge.textContent = !navigator.onLine ? 'Offline' : `${items.length} unsent`;
  badge.className = `pending pending--${navigator.onLine ? level : 'warn'}`;
}

const toastError = (err) => toast(err?.message ?? String(err), { error: true });

let hadWatchWork = false;
let watchDeleter = null;
let watchRecheck = null;
async function saveWatchEntry(entry, blob) {
  const s = getSettings();
  const recordedAt = Number.isFinite(entry.started_at) ? new Date(entry.started_at).toISOString() : null;
  const phone = fromPhone(entry);
  const res = await saveCapturedAudio({
    blob, durationMs: entry.duration_ms ?? null, language: s.listen, template: s.template,
    title: `${phone ? 'Recovered' : 'Watch'} · ${timeOfDay(recordedAt ?? new Date().toISOString())}`,
    source: phone ? 'device' : 'watch', externalId: entry.id, recordedAt, prepared: entry.ai ?? null,
    watchBattery: phone ? null : watchBattery(entry),
    pauses: entry.pauses ?? null,
    threadParent: phone ? null : entry.parent ?? null, threadClaude: entry.parent_claude === true,
    ...inboxEntryFields(entry, { language: s.listen }),
  });
  if (res.prepared) noteJobDone({ recordingId: res.rec.id, ok: entry.ai?.state !== 'failed', silent: entry.ai?.state === 'silent' });
  if (res.prepared && entry.ai?.state === 'done') effectsThenAnswers(res.rec.id).then(() => replyToWatch(res.rec.id, { mulloOnly: true })).catch(console.warn);
  return res;
}

async function replyToWatch(id, { mulloOnly = false } = {}) {
  const rec = await getRecording(id);
  if (!rec || rec.source !== 'watch' || !rec.external_id) return;
  const threads = watchThreadsOnPhone();
  if (threads && claudeReplyFor(await requestsFor(id))) { syncWatchCopy(id); return; }
  const smart = replyForNote(rec);
  if (!smart && mulloOnly) return;
  const labels = (await actionsFor(id)).filter((a) => a.status !== 'cancelled').map((a) => a.label);
  const reply = smart ?? { kind: 'ready', lines: [readyLine(labels)] };
  const asks = threads ? asksForNote(rec) : [];
  const said = threads ?saidFor((await transcriptFor(id).catch(() => null))?.segments, rec.title) : {};
  sendWatchReply({ note: rec.external_id, title: rec.title || 'Watch note', ...reply, ...(asks.length ? { asks } : {}), ...said, at: Date.now() });
}

const watchRefresh = new Map();
const WATCH_SHOWN = 'echo:watch:shown';
const WATCH_KEEPS_MS = 3 * 24 * 3600e3;
async function watchCopyOf(rec, claude) {
  const smart = claude?.reply ?? replyForNote(rec);
  const tasks = (await actionsFor(rec.id)).filter((a) => a.status !== 'cancelled');
  const reply = smart ?? (tasks.length
    ? { kind: 'ready', lines: [readyLine(tasks.map((a) => (a.status === 'done' ? `✓ ${a.label}` : a.label)))] }
    : { kind: 'did', lines: ['All set'] });
  return { note: watchIdOf(rec), title: rec.title || (rec.source === 'watch' ? 'Watch note' : 'Note'), ...reply, asks: asksForNote(rec),
    ...(claude?.said ?? saidFor((await transcriptFor(rec.id).catch(() => null))?.segments, rec.title)) };
}
function syncWatchCopy(id) {
  if (!id || !watchThreadsOnPhone()) return;
  clearTimeout(watchRefresh.get(id));
  watchRefresh.set(id, setTimeout(async () => {
    watchRefresh.delete(id);
    const rec = await getRecording(id).catch(() => null);
    if (!rec || rec.source !== 'watch' || !rec.external_id || rec.deleted_at) return;
    const at = Date.parse(rec.recorded_at ?? '') || 0;
    if (!at || Date.now() - at > WATCH_KEEPS_MS) return;
    const claude = claudeReplyFor(await requestsFor(id).catch(() => []));
    const copy = await watchCopyOf(rec, claude);
    const { send, shown } = watchShownStep(disk.get(WATCH_SHOWN, {}), id, copyPrint(copy), { noteAt: at, freshAt: claude?.at, now: Date.now(), keepsMs: WATCH_KEEPS_MS });
    disk.set(WATCH_SHOWN, shown);
    if (send) sendWatchReply({ ...copy, at: claude?.at ?? at + (Number(rec.duration_ms) || 0) });
  }, 800));
}
let phoneNotesTimer = null;
function syncPhoneNotes() {
  if (!watchHere() || !watchThreadsOnPhone()) return;
  clearTimeout(phoneNotesTimer);
  phoneNotesTimer = setTimeout(async () => {
    const [recordings, requests] = await Promise.all([listRecordings(), requestsByNote()]);
    for (const { rec, claude, alias, thread } of phoneNotesForWatch({ recordings, requests, shown: disk.get(WATCH_SHOWN, {}) })) {
      if (!rec.watch_alias && !(await updateRecording(rec.id, { watch_alias: alias, watch_thread: thread }, { expected: rec.updated_at, reason: 'Mullo AI: on your watch too' })).ok) continue;
      const copy = { ...(await watchCopyOf({ ...rec, watch_alias: alias }, claude)), thread };
      const { send, shown } = watchShownStep(disk.get(WATCH_SHOWN, {}), rec.id, copyPrint(copy), { noteAt: claude.at, now: Date.now(), keepsMs: WATCH_KEEPS_MS });
      disk.set(WATCH_SHOWN, shown);
      if (send) sendWatchReply({ ...copy, at: claude.at });
    }
  }, 1500);
}
on('watch-refresh', ({ id } = {}) => { syncWatchCopy(id); syncPhoneNotes(); });
on('changed', (c) => {
  if (!watchThreadsOnPhone() || !c) return;
  if (c.table !== 'activity') syncPhoneNotes();
  if (c.table === 'recordings' && c.id) syncWatchCopy(c.id);
  else if (c.table === 'action_items' && c.id) getAction(c.id).then((a) => a?.recording_id && syncWatchCopy(a.recording_id)).catch(() => {});
  else if (c.pulled || c.table === null) {
    listRecordings().then((all) => all.filter((r) => r.source === 'watch' && Date.now() - (Date.parse(r.recorded_at ?? '') || 0) < WATCH_KEEPS_MS)
      .forEach((r) => syncWatchCopy(r.id))).catch(() => {});
  }
});

const effectsThenAnswers = (id, opts) => runEffects(id, opts).then((r) => (r?.ok ? answerWaiting(id) : null));
const visualAfterSummary = (id) => { makeVisual(id, { auto: true }).then((r) => { if (r?.ok) refresh(); }).catch(console.warn); };
const visualSoon = new Map();
function visualFollows(id) {
  if (!id || !visualTester()) return;
  clearTimeout(visualSoon.get(id));
  visualSoon.set(id, setTimeout(() => { visualSoon.delete(id); followEdits(id).catch(console.warn); }, 1500));
}
on('changed', (c) => {
  if (!c?.id || !visualTester()) return;
  if (c.table === 'recordings') visualFollows(c.id);
  else if (c.table === 'action_items') getAction(c.id).then((a) => visualFollows(a?.recording_id)).catch(() => {});
});
on('visual', () => refresh());

async function retryEffects() {
  const since = getSettings().effectsSince;
  if (!since) return;
  const now = Date.now();
  const again = retryNotes(await listRecordings(), { since, now });
  for (const id of again) {
    try { await effectsThenAnswers(id); } catch (err) { console.warn(err); }
  }
}

async function byItselfLeftOver() {
  for (const id of leftNotes(await listRecordings())) {
    try {
      if ((await byItselfLeft(id)).ok) refresh();
    } catch (err) { console.warn(err); }
  }
  for (const id of namesLeft(await listRecordings())) {
    try {
      if ((await applyNames(id)).changed) refresh();
    } catch (err) { console.warn(err); }
  }
}

let answerQueue = Promise.resolve();
const readAnswer = (id) => {
  answerQueue = answerQueue.then(() => runAnswerPass(id)).then((r) => { if (r?.ok) refresh(); }, console.warn);
  return answerQueue;
};
on('agent-answer', (id) => { readAnswer(id); });
let repliesTimer = null;
function closeRepliesSoon() {
  clearTimeout(repliesTimer);
  repliesTimer = setTimeout(() => { closeAnsweredReplies().then((n) => { if (n) refresh(); }).catch(console.warn); }, 1000);
}
on('changed', (c) => { if (c && (c.table === 'agent_requests' || c.pulled || c.table === null)) closeRepliesSoon(); });
async function answersLeftOver() {
  closeRepliesSoon();
  for (const id of await answersToCheck()) await readAnswer(id);
}

function tidySoon() {
  setTimeout(() => { tidyToday().then((r) => { if (r?.state === 'tidied') refresh(); }).catch(console.warn); }, 20_000);
}

async function catchUpEffects() {
  if (!effectsAllowed()) return;
  const now = Date.now();
  const since = catchUpSince(now);
  for (const id of catchUpNotes(await listRecordings(), { now, since })) {
    try { await effectsThenAnswers(id); } catch (err) { console.warn(err); }
  }
}

async function takeAccountInbox(opts) {
  const n = await trackImport(() => collectAccountInbox({
    findExisting: (id, note) => existingWatchNote({ ...(note?.entry ?? {}), id, ai: note?.ai }, { adopted: afterAdopted }),
    save: (note) => saveWatchEntry({ ...(note.entry ?? {}), id: note.id, ai: note.ai }, null),
  }, opts));
  if (n) { refresh(); updateMood(); }
}

function afterAdopted(rec) {
  if (rec?.effects?.state === 'done' && rec.effects.auto === 'device') {
    byItselfLeft(rec.id).then((r) => { if (r?.ok) refresh(); }).catch(console.warn);
    return;
  }
  if (rec?.status !== 'ready' || (rec.effects && !(rec.effects.by === 'server' && rec.effects.state !== 'done'))) return;
  runEffects(rec.id, { serverClaim: true })
    .then(async (r) => {
      if (r?.applied) await syncNow({ pull: true });
      if (r?.ok) await answerWaiting(rec.id);
    })
    .then(() => replyToWatch(rec.id, { mulloOnly: true }))
    .catch(console.warn);
}

async function takeWatchRecordings() {
  const n = await trackImport(() => drainWatchInbox({
    findExisting: (id, entry) => existingWatchNote(entry, { adopted: afterAdopted }),
    fetchAudio: (id) => fetch(`watch-inbox/${encodeURIComponent(id)}`),
    save: saveWatchEntry,
    needsAudio: (rec) => (rec.source === 'watch' || rec.source === 'device') && needsAudio(rec),
    addAudio: (rec, blob, entry) => addAudioTo(rec, blob, entry.duration_ms ?? null),
    deleteWatchNote: async (watchId) => {
      if (watchDeleter?.inboxDelete && mulloAccount().user()) {
        const state = await watchDeleter.inboxDelete(watchId).catch(() => null);
        if (!['deleted', 'none', 'off'].includes(state)) return false;
      }
      for (let tries = 0; tries < 2; tries += 1) {
        const rec = await findByWatchId(watchId);
        if (!rec) return true;
        if ((await deleteRecording(rec, { reason: 'deleted on your watch' }))?.ok) return true;
      }
      return false;
    },
  }));
  const working = watchNotesWorking().length;
  if (n || working || hadWatchWork) { refresh(); updateMood(); }
  hadWatchWork = working > 0;
  clearTimeout(watchRecheck);
  if (working) watchRecheck = setTimeout(() => takeWatchRecordings().catch(toastError), 20_000);
}

async function phoneWaitsAgain() {
  if (!onPhoneAvailable() || !(await anyWaitingForPhone())) return;
  await resumeWaiting();
}

let settleTimer = null;
function settleSoon(ms = 3000) {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => { settleWork().catch(console.warn); }, ms);
}

function syncAiPrefs() {
  const s = getSettings();
  pushAiPrefs({
    listen: s.listen,
    target: transcriptTarget(s, s.listen),
    vocabulary: s.vocabulary,
    template: engineTemplate(s.template),
    template_id: s.template,
    keep: s.serverKeep,
    own_words: s.shortNotesOwnWords !== false,
    ...watchLimitsHere(s),
  });
}

const scriptUrls = globalThis.trustedTypes?.createPolicy('mullo', {
  createScriptURL: (url) => {
    if (url !== 'sw.js') throw new TypeError(`script URL not allowed: ${url}`);
    return url;
  },
});

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    const sw = scriptUrls ? scriptUrls.createScriptURL('sw.js') : 'sw.js';
    navigator.serviceWorker.register(sw).catch((err) => console.warn('service worker not registered', err));
  }
}

let aiAsk = null;

async function finishSignInRedirect(accounts) {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  const error = params.get('error_description') || params.get('error');
  const pending = redirectPending();
  if (!pending || (!code && !error)) return;
  history.replaceState(null, '', location.pathname + (pending.back || location.hash));
  const acct = pending.which === 'mullo' ? accounts.mullo : accounts.notes;
  if (error) {
    acct.finishRedirect('').catch(() => {});
    toast(/denied|cancel/i.test(error) ? 'Sign-in cancelled.' : `Sign-in didn't work: ${error}`, { error: true });
    return;
  }
  noteTicked(Boolean(pending.ticked));
  try {
    const user = await acct.finishRedirect(code);
    toast(pending.which === 'mullo' ? `Signed in to Mullo as ${user.email}` : `Signed in as ${user.email}`);
  } catch (err) {
    noteTicked(false);
    toast(err.message, { error: true });
  }
}

async function boot() {
  document.documentElement.dataset.shell = dictateAvailable() ? 'windows' : 'computer';
  applyTheme(getSettings().appearance);
  applyRail();
  applyListWidth();
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  const config = withBrowserServer(await loadConfig());
  await connect(config);
  if (location.hash === HANDOVER_HASH && canExport()) {
    view()?.replaceChildren(h('p', { class: 'notice' }, 'Moving your notes to the new Mullo…'));
    await exportLibrary();
    return;
  }
  const moved = importPending()
    ? await importLibrary().catch((err) => { logError(err, 'handover import'); return { ok: false, missing: [] }; })
    : null;
  if (moved && !moved.ok) setTimeout(() => toast('Mullo couldn\'t finish moving your notes. They\'re safe on this phone; it tries again next time Mullo starts.', { error: true }), 1500);
  const acct = createAccount({ url: config.supabaseUrl, key: config.supabaseAnonKey });
  useAccount(acct);
  setSession(accountSession(acct.user()));
  on('account', (user) => { setSession(accountSession(user)); refresh({ force: true }); if (user) whenSignedIn(); });
  installAudit();
  noteServer(config.supabaseUrl);
  startCloudSync();
  pullWhileOnScreen();
  on('cloud', () => { if (currentScreen === 'settings') refresh(); });
  on('settings-pulled', () => refresh());
  on('cloud', () => { takeAccountInbox().catch(console.warn); });
  await flushAudit();

  const mullo = config.aiPlan === 'pro' || config.aiPlan === 'account';
  const ai = mullo && config.ownServer && config.mulloSupabaseUrl
    ? createAccount({ url: config.mulloSupabaseUrl, key: config.mulloSupabaseAnonKey, store: mulloSessionStore, event: 'mullo-account' })
    : acct;
  useMulloAccount(ai);
  const aiEvent = ai === acct ? 'account' : 'mullo-account';
  if (ai !== acct) on('mullo-account', () => refresh({ force: true }));
  let linking = null;
  let linkRefused = null;
  const linkPro = () => {
    const user = ai.user();
    if (config.aiPlan !== 'pro' || !config.aiKey || !user || ai.proLinked() || linkRefused === user.id) return Promise.resolve();
    linking ??= ai.linkPro(config.bridgeUrl, config.aiKey)
      .then((done) => { if (done) { toast('Mullo Pro is now part of your account'); checkPlan(); } })
      .catch((err) => { if (!err.offline) linkRefused = user.id; console.warn('Mullo Pro link:', err.message); })
      .finally(() => { linking = null; });
    return linking;
  };
  const credential = async () => {
    const token = await ai.accessToken();
    if (!token) return config.aiKey;
    if (config.aiKey && !ai.proLinked()) await linkPro();
    return token;
  };
  const own = mullo ? ownAi(config) : null;
  const ownT = mullo ? ownStt(config) : null;
  const remote = createRemoteEngine({
    bridgeUrl: config.bridgeUrl, authKey: mullo ? credential : config.aiKey,
    ownKey: own?.sealed ?? null, ownProvider: own?.provider ?? null, ownTranscribe: own?.transcribe?.id ?? null, ownJob: own?.job ?? null, ownUnknown: Boolean(own?.unknown),
    sttKey: ownT?.sealed ?? null, sttProvider: ownT?.provider ?? null, sttTranscribe: ownT?.transcribe?.id ?? null, sttUnknown: Boolean(ownT?.unknown),
    me: () => (account().on ? account().user()?.name ?? null : null),
  });
  watchDeleter = mullo ? remote : null;
  const sentTo = recipientsFor({ transcript: transcriptKey({ think: own, stt: ownT })?.provider ?? null, text: textKey({ think: own })?.provider ?? null });
  const checkPlan = async () => {
    const user = ai.user();
    if (!mullo || !remote || !user) return;
    const before = knownPlan(user.id);
    try { rememberPlan(user.id, await remote.me()); } catch (err) { if (!err.offline) console.warn('Mullo plan:', err.message); }
    if (!before?.effects && knownPlan(user.id)?.effects) catchUpEffects().catch(console.warn);
  };
  let planCheckedAt = 0;
  const checkPlanNow = () => { planCheckedAt = Date.now(); checkPlan(); };
  const checkPlanSometimes = () => { if (Date.now() - planCheckedAt > 10 * 60_000) checkPlanNow(); };
  useAiGate((job) => {
    const user = ai.user();
    const plan = user ? knownPlan(user.id) : null;
    return aiOpenFor(job, {
      legalWaits: Boolean(legalPending(plan)),
      viaMullo: mullo,
      signedIn: Boolean(user),
      consented: Boolean(user) && aiConsented(user.id, sentTo),
      proKey: config.aiPlan === 'pro', planActive: Boolean(plan?.active),
      paysOwn: Boolean(remote?.paysOwn), thinksOwn: Boolean(remote?.thinksOwn), onPhone: onPhoneSwitchOn(),
    });
  });
  const legalHere = Boolean(mullo && remote && typeof config.bridgeUrl === 'string');
  legalServer = legalHere ? (config.bridgeUrl || location.origin).replace(/\/+$/, '') : null;
  const acceptLegal = async (version = null) => {
    if (!legalHere) throw new Error('Sign in to Mullo first.');
    try { await ai.server(legalServer, '/api/legal/accept', version ? { version } : {}); } finally { await checkPlan(); }
    resumePending().catch(toastError);
  };
  on(aiEvent, async (user) => {
    if (!user) return;
    await linkPro();
    if (takeTicked() && legalHere) await acceptLegal().catch((err) => console.warn('Mullo legal:', err.message));
    else {
      planCheckedAt = Date.now();
      await checkPlan();
      resumePending().catch(toastError);
    }
    await welcomeIfNew().catch(console.warn);
  });
  const welcomeIfNew = async () => {
    const user = mullo ? mulloAccount().user() : null;
    if (!user || !canReach('welcome') || record.isBusy() || !mayWelcomeOn(location.hash)) return;
    const hasRecordings = (await listRecordings()).length > 0;
    if (!shouldWelcome({ signedIn: true, userId: user.id, hasRecordings, done: isDone(user.id) })) return;
    if (mayWelcomeOn(location.hash) && !record.isBusy()) location.hash = '#/welcome';
  };
  on('ai-plan', () => { refresh(); resumePending().catch(toastError); });
  aiAsk = () => {
    const user = mullo ? ai.user() : null;
    return user && askingNow() && !aiConsented(user.id, sentTo) ? { userId: user.id, to: sentTo, server: legalServer ?? location.origin } : null;
  };
  on('ai-consent', (yes) => {
    if (yes) { toast('Thanks. Mullo\'s AI is on.'); resumePending().catch(toastError); }
    refresh({ force: true });
  });
  await finishSignInRedirect({ notes: acct, mullo: ai });
  useNoteSaver({ save: saveTypedNote, undo: undoTypedNote });
  if (remote) { useRemoteEngine(remote); useChat(remote); useTeach(remote); useVisual(remote); useEffects(remote, { on: () => Boolean(knownPlan(mulloAccount().user()?.id)?.effects) && getSettings().effectsOn }); }
  usePassState(serverPassState);
  reportBackground().catch(console.warn);
  tidySoon();
  on('ai-plan', () => { reportBackground().catch(console.warn); });
  on('settings', () => { reportBackground().catch(console.warn); });
  on('watch-note-deleted', (watchId) => { if (remote?.watchForget && mulloAccount().user()) remote.watchForget(watchId).catch(() => {}); });
  if (remote?.accountChanged) tellPhones({ send: (ids) => remote.accountChanged(ids), on: () => Boolean(mulloAccount().user()) });
  useAnswers({ on: () => Boolean(knownPlan(mulloAccount().user()?.id)?.effects) });
  useAfterSummary((id, { first } = {}) => { autoDraft(id).catch(console.warn); if (first) effectsThenAnswers(id).then(() => replyToWatch(id)).catch(console.warn); visualAfterSummary(id); });
  useGoogle(mullo && !config.ownServer && typeof config.bridgeUrl === 'string' ? (config.bridgeUrl || location.origin).replace(/\/+$/, '') : null);
  useStore(mullo && !config.ownServer && typeof config.bridgeUrl === 'string' ? (config.bridgeUrl || location.origin).replace(/\/+$/, '') : null);
  useFunnel(mullo && !config.ownServer && typeof config.bridgeUrl === 'string' ? (config.bridgeUrl || location.origin).replace(/\/+$/, '') : null);
  useTeachReport(mullo && typeof config.bridgeUrl === 'string' ? (config.bridgeUrl || location.origin).replace(/\/+$/, '') : null, () => mulloAccount());
  useSummaryVotes(mullo && typeof config.bridgeUrl === 'string' ? (config.bridgeUrl || location.origin).replace(/\/+$/, '') : null, () => mulloAccount());
  useSwitches(mullo && typeof config.bridgeUrl === 'string' ? (config.bridgeUrl || location.origin).replace(/\/+$/, '') : null, {
    read: async () => {
      const state = { own_key: Boolean(ownAi(config) || ownStt(config)), own_server: Boolean(config.ownServer) };
      if (!onPhoneAvailable()) return state;
      const st = await onPhoneStatus(getSettings().listen);
      if (typeof st?.on !== 'boolean') return state;
      return { ...state, on_phone: st.on, transcript_only: st.on && getSettings().transcriptOnly === true };
    },
  });
  checkSwitches();
  on(aiEvent, (user) => { if (user) checkSwitches(); });
  on('settings', () => switchesSoon());
  usePush(mullo && typeof config.bridgeUrl === 'string' ? (config.bridgeUrl || location.origin).replace(/\/+$/, '') : null);
  syncPush();
  useClaudeNudge(mullo && typeof config.bridgeUrl === 'string' ? (config.bridgeUrl || location.origin).replace(/\/+$/, '') : null);
  on(aiEvent, (user) => { if (user) syncPush(); });
  useAccountInbox(mullo && !config.ownServer && typeof config.bridgeUrl === 'string' ? (config.bridgeUrl || location.origin).replace(/\/+$/, '') : null);
  const claimStore = () => claimQuietly().then((n) => { if (n) checkPlanNow(); }).catch(() => {});
  claimStore();
  on(aiEvent, (user) => { if (user) claimStore(); });
  const checkGoogle = () => { if (acct.user()) googleStatus().then(() => googleSoon(3000)).catch(() => {}); };
  on('changed', (c) => { if (c?.table === 'action_items' || c?.table === 'recordings') googleSoon(); });
  on('account', checkGoogle);
  checkGoogle();
  useSpeechCheck(checkSpeech);
  syncAiPrefs();
  on('settings', syncAiPrefs);
  on('ai-plan', syncAiPrefs);
  on('plan-minutes', syncAiPrefs);
  const stopUploadSoon = () => { pushStopUpload().catch(() => {}); };
  stopUploadSoon();
  on('settings', stopUploadSoon);
  on('ai-plan', stopUploadSoon);
  on('plan-minutes', stopUploadSoon);
  on(aiEvent, stopUploadSoon);
  const watchChoicesSoon = () => { pushWatchChoices({ ownServer: Boolean(config.ownServer) }).catch(() => {}); };
  watchChoicesSoon();
  on('settings', watchChoicesSoon);
  on('ai-plan', watchChoicesSoon);
  on('plan-minutes', watchChoicesSoon);
  on(aiEvent, watchChoicesSoon);
  if (onPhoneAvailable()) {
    onPhoneStatus(getSettings().listen).catch(() => {});
    setInterval(() => { if (document.visibilityState === 'visible') phoneWaitsAgain().catch(toastError); }, 60_000);
  }
  setInterval(() => { if (document.visibilityState === 'visible') settleWork().catch(console.warn); }, 60_000);
  on('changed', (c) => { if (c?.table === 'recordings' && c.pulled) settleSoon(); });
  let byItselfTimer = null;
  on('changed', (c) => {
    if (c?.table !== 'recordings' || !c.pulled) return;
    clearTimeout(byItselfTimer);
    byItselfTimer = setTimeout(() => byItselfLeftOver().catch(console.warn), 1000);
  });
  let reminderTimer = null;
  const remindersSoon = (ms = 500) => { clearTimeout(reminderTimer); reminderTimer = setTimeout(() => syncReminders({ evening: eveningOnPhone() && wrapupOn() }).catch(console.warn), ms); };
  const takeReminderTaps = () => applyReminderTaps().then((n) => (afternoonOnPhone() ? applyNudgeAnswers().then((m) => n + m) : n))
    .then((n) => { if (n) refresh({ force: true }); }).catch(console.warn).finally(() => remindersSoon(0));
  on('changed', (c) => { if (c?.table === 'action_items' || c?.table === 'recordings' || (c?.table === 'agent_requests' && wrapupOn())) remindersSoon(); });
  on('settings', () => remindersSoon(0));
  takeReminderTaps();
  let keepTimer = null;
  const keepAudioSoon = (ms = 2000) => {
    clearTimeout(keepTimer);
    keepTimer = setTimeout(() => {
      if (getSettings().keepAudio === 'keep' || activeJobs() > 0) return;
      expireAudio().then((r) => { if (r.count) refresh(); }).catch(console.warn);
    }, ms);
  };
  on('settings', () => keepAudioSoon(0));
  recordingInProgress(false);

  setContext({ config, refresh, go: (hash) => { location.hash = hash; }, toast, acceptLegal });
  if (provideDictateContext(config)) {
    dictate.showEntry();
    onDictate('changed', (what) => { dictate.changed(what); if (currentScreen === 'dictate') refresh(); });
    onDictate('state', (now) => { dictate.stateChanged(now); if (currentScreen === 'dictate') refresh(); });
  }
  for (const panel of Object.values(PANELS)) registerActions(panel.actions);
  registerActions(toastActions);
  registerActions(legalActions);
  registerActions(consentActions);
  registerActions(taskDraftActions);
  registerActions(calendarMenuActions);
  registerActions(tagSheetActions);
  registerActions(railActions);
  registerActions(sideTagActions);
registerActions(profileActions);
registerActions(frameActions);
  installErrorLog();
  registerActions({ 'record-open'(el) { flyHome(el, () => { location.hash = '#/record'; }); } });
  registerActions({
    'capsule-ask-notes'() { library.openAskSheet(); refresh({ force: true }); },
    'capsule-ask-all'() { askAboutTag(followedTag()); search.openAsk(); location.hash = '#/ai'; },
    'capsule-open-record'() { location.hash = '#/record'; },
    'capsule-record-options'() { if (!record.isBusy()) location.hash = '#/record'; },
  });
  registerActions({ 'skip-to-content'() { skipToContent(view()); } });

  const versionWatch = createVersionWatch({
    fetchVersion: fetchPublishedVersion,
    isOnline: () => navigator.onLine,
    isBusy: () => record.isBusy() || activeJobs() > 0,
    beforeReload: saveDrafts,
    reload: () => location.reload(),
  });

  if (isIphoneApp()) installEdgeSwipe(() => swipeBack({ closeSettings, go: (hash) => { location.hash = hash; } }));

  installEvents({
    onBack,
    onRoute: () => {
      leaveLayers();
      const back = historyDepth();
      noteRoute(location.hash, window.scrollY, { back });
      if (back && !wideWindow()) showKept(location.hash);
      rememberScreen(location.hash);
      refresh({ force: true });
      if (!back) tidyNoteAddress().catch(console.warn);
      const opened = parseRoute(location.hash);
      if (opened.screen === 'recording') agentResultsFor(opened.params.id).catch(console.warn);
    },
    onFocus: () => { if (currentScreen === 'recording') { recording.lookAgain(); refresh(); } keepScreenOnAgain(); versionWatch.check(); flushAudit(); takeWatchRecordings().catch(toastError).finally(() => takeAccountInbox().catch(console.warn)); syncOnFocus(); checkPlanSometimes(); googleSoon(2000); settings.focused(); takeReminderTaps(); keepAudioSoon(); phoneWaitsAgain().catch(toastError); collectSummaries().catch(toastError); resumeOffline().catch(toastError); settleSoon(2000); tidySoon(); },
    onWatch: () => { takeWatchRecordings().catch(toastError).finally(() => keepAudioSoon()); },
    onReminderTap: takeReminderTaps,
    onPush: () => { syncPush(); },
    onGoogle: googleAnswer,
    onStore: (detail) => { if (storeAnswer(detail) === 'update') claimStore(); },
    onLeaveMullo: settings.leaveMulloServer,
    onScroll: () => { hideToastOnScroll(); const dock = document.getElementById('capsule'); if (dock && currentScreen === 'recording') capsuleScrolled(dock); },
    onKey: (event) => profileKey(event) || newTagKey(event) || onKey(event, view()) || settingsKey(event) || railKey(event) || tagKey(event, { ...parseRoute(location.hash, { wide: wideWindow() }), wide: wideWindow() }),
    noteDrag,
    onPress: leaveNewTag,
    onNav: (tab) => { navClicked(tab); if (location.hash.split('?')[0] === `#/${tab}`) refresh({ force: true }); },
    onDraft: noteDraft,
    onDrag: hideToastOnDrag,
    onConnectivity: () => { updatePendingBadge(); refresh(); updateMood(); flushAudit(); syncSoon(1000); resumeOffline().catch(toastError); },
    onIdle: () => { if (stale) setTimeout(() => { if (stale && !textFieldFocused()) refresh(); }, 0); },
    isBusy: record.isBusy,
    onError: (err, where) => {
      console.error(err);
      logError(err, where);
      toast(err?.message ?? 'Something went wrong', { error: true });
    },
  });

  on('changed', () => refresh());
  on('drafting', () => refresh());
  on('job-started', () => { refresh(); updateMood(); });
  on('uploading', () => refresh());
  on('job-done', async (done) => {
    noteJobDone(done);
    refresh();
    updateMood();
    keepAudioSoon();
    const { recordingId, ok, error, aiError, transcribeError, silent, offline, pending, waiting, notHere, stopped } = done;
    const rec = await getRecording(recordingId);
    if (!rec || stopped) return;
    if (done.lost) return;
    if (done.code === CONFIRM_LONG_CODE) {
      if (done.confirmLong?.fresh) toast(longHeldToast(rec.title, rec.duration_ms));
      return;
    }
    if (!ok && (waiting || notHere) && !error) return;
    if (pending && !transcribeError) return toast(`“${rec.title}”: ${error}`);
    if (!ok || aiError || transcribeError) checkPlanNow();
    if (silent) toast('No speech heard in that recording - nothing was sent to the AI');
    else if (!ok) toast(`“${rec.title}”: ${error}${offline ? ' Tap Re-transcribe when you have signal.' : ''}`, { error: true });
    else if (offline) toast(`“${rec.title}” is saved, but the connection dropped before the transcript came back - open it and tap Re-transcribe when you have signal.`, { error: true });
    else if (transcribeError || aiError) toast(savedButLine({ title: rec.title, transcribeError, transcribeCode: done.transcribeCode, aiError }), { error: true });
  });
  on('pending', updatePendingBadge);
  setInterval(updatePendingBadge, 30_000);

  updatePendingBadge();
  if (needsLibraryBelow(location.hash, history.state)) {
    const target = location.hash;
    history.replaceState({ mulloDepth: depthNow + 1 }, '', '#/library');
    noteRoute('#/library', 0, { back: historyDepth() });
    history.pushState(null, '', target);
  }
  noteRoute(location.hash, 0, { back: historyDepth() });
  window.mulloSaveAudio = (url) => { saveAudio(String(url ?? '')); return true; };
  window.mulloBackAtRoot = () => {
    const at = location.hash;
    if (!at || at === '#' || at === '#/' || at === '#/library') return false;
    location.replace('#/library');
    return true;
  };
  importStarted();
  let held = true;
  const release = () => { if (held) { held = false; importDone(); } };
  setTimeout(release, 15_000);
  await welcomeIfNew().catch((err) => logError(err, 'first-run flow'));
  const firstRender = location.hash.startsWith('#/rec/') ? render() : await render();
  const resumed = await resumePending({ keep: await heldUploadIds() });
  const upgraded = await upgradeOfflineSummaries();
  if (resumed + upgraded) {
    toast([
      resumed ? `Finishing ${resumed} recording${resumed > 1 ? 's' : ''}` : null,
      upgraded ? `improving ${upgraded} offline summar${upgraded > 1 ? 'ies' : 'y'} with Mullo’s AI` : null,
    ].filter(Boolean).join(' · ').replace(/^./, (c) => c.toUpperCase()));
  }
  await takeWatchRecordings().catch(toastError);
  await takeAccountInbox({ force: true }).catch(console.warn);
  retryEffects().catch(console.warn).then(() => answerLeftOver()).catch(console.warn);
  byItselfLeftOver().catch(console.warn);
  answersLeftOver().catch(console.warn);
  release();
  await firstRender;
  settleSoon(5000);
  keepAudioSoon(5000);
  linkPro();
  checkPlanNow();
  versionWatch.start();
  registerServiceWorker();
}

boot().catch((err) => {
  console.error(err);
  const root = view();
  if (root) root.replaceChildren(h('p', { class: 'notice notice--alert' }, `The app could not start: ${err.message}`));
});
