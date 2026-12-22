import { getRecording, listRecordings, updateRecording, addNoteUpdate, removeNoteUpdate } from './recordings.js';
import { listActions, getAction, setActionStatus, setActionRepeat, setActionDue, renameAction } from './actions.js';
import { transcriptFor } from './transcripts.js';
import { getSettings, updateSettings, memoryToSend, addMemory, removeMemory, editMemory, undoMemoryChange } from '../core/settings.js';
import { docForPass } from '../core/memory-doc.js';
import { newId } from '../core/ids.js';
import { localDate } from '../core/dates.js';
import { emit } from '../core/bus.js';
import { answersAllowed } from './answers.js';
import { MAX_TASKS, newestFirst, pickCandidates, summaryLines, headlinesFor, candidatesFor, withSeparated, unlinkedFrom, aboutOf } from './effects-context.js';
import { claimInAccount, takeLeftInAccount, pendingTake, syncNow } from '../core/cloud-sync.js';
import { fileAutoRequest, cancelAutoRequest, requestsFor, threadPrior } from './agent.js';
import { passCards, answersWith, readPassResult, proposalTargets, closeSince, mayClose, closeReason, answeredLine, lineNotes, closedProposal, keptFact, editOf, keptEdit, threadParentOf, threadPick, replyToClaude, withThreadFollows, withWholeWords, filingOf, filingAnswered, nameTarget, NAMED_REASON, maybeAnswered } from './effects-result.js';
import { knownPlan } from '../core/ai-plan.js';
import { mulloAccount } from '../core/account.js';

export const STALE_MS = 10 * 60_000;
export const MAX_TRIES = 2;
export { MAX_TASKS };
const DAY_MS = 24 * 60 * 60_000;
const REFUSED = new Set(['effects_off', 'effects_limit', 'effects_own_key']);
const REFUSED_STATUS = new Set([402, 403, 413, 429]);
export const notNow = (err) => err?.notSent === true || err?.status === 401 || err?.code === 'signin' || err?.code === 'legal';
const ms = (s) => Date.parse(s ?? '') || 0;

let engine = null;
let allowed = () => false;
let pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
export function useEffects(e, { on, wait } = {}) {
  engine = e?.effects ? e : null;
  if (on) allowed = on;
  if (wait) pause = wait;
}
export function partialsOn() {
  try { return Boolean(knownPlan(mulloAccount()?.user?.()?.id)?.admin); } catch { return false; }
}
export const THREAD_PULL_MS = 10_000;
async function pullForThread() {
  let timer;
  const pull = (async () => { await syncNow({ pull: true }); await syncNow({ pull: true }); })().catch(() => {});
  await Promise.race([pull, new Promise((resolve) => { timer = setTimeout(resolve, THREAD_PULL_MS); })]);
  clearTimeout(timer);
}
export const effectsAllowed = () => Boolean(engine) && Boolean(allowed());
export async function memoryStep(payload) {
  if (!effectsAllowed() || typeof engine.effects !== 'function') throw Object.assign(new Error('Mullo AI is off here.'), { code: 'effects_off' });
  return engine.effects(payload);
}

export function eligible(rec, { since = null, now = Date.now() } = {}) {
  if (!rec || rec.transcript_only || !rec.summary) return false;
  if (since && (!rec.recorded_at || ms(rec.recorded_at) < ms(since))) return false;
  const e = rec.effects;
  if (!e) return true;
  if (e.state === 'checking') return now - ms(e.at) > STALE_MS && (e.tries ?? 0) + 1 < MAX_TRIES;
  if (e.state === 'failed') return (e.tries ?? 0) < MAX_TRIES;
  return false;
}

const unmarkedToday = (rec, now) => !rec.effects && ms(rec.recorded_at) >= now - DAY_MS;

export function catchUpNotes(recordings, { now = Date.now(), since = null, max = 5 } = {}) {
  if (!since) return [];
  return recordings.filter((rec) => unmarkedToday(rec, now) && eligible(rec, { since, now }))
    .sort(newestFirst).slice(0, max).map((rec) => rec.id);
}

export function retryNotes(recordings, { now = Date.now(), since = null, max = 5 } = {}) {
  if (!since) return [];
  const again = (rec) => rec.effects?.state === 'failed'
    || (rec.effects?.state === 'checking' && now - ms(rec.effects.at) > STALE_MS) || unmarkedToday(rec, now);
  return recordings.filter((rec) => again(rec) && eligible(rec, { since, now }))
    .sort(newestFirst).slice(0, max).map((rec) => rec.id);
}

export function catchUpSince(now = Date.now()) {
  const kept = getSettings().effectsSince;
  if (kept) return kept;
  const since = new Date(now - DAY_MS).toISOString();
  updateSettings({ effectsSince: since });
  return since;
}

export { pickCandidates, headlinesFor, candidatesFor } from './effects-context.js';

export { filingOf, repeatsOf } from './effects-result.js';

export const passEngine = () => (engine && allowed() && !engine.thinksOwn ? engine : null);

export async function writeEffects(id, change, { batch } = {}) {
  for (let tries = 0; tries < 3; tries++) {
    const now = await getRecording(id);
    if (!now) return { ok: false, error: 'That note is gone.' };
    const res = await updateRecording(id, change(now), { expected: now.updated_at, reason: 'Mullo AI', batch });
    if (res.ok || !res.conflict) return res;
  }
  return { ok: false, conflict: true, error: 'The note changed meanwhile - try again.' };
}

const mark = (id, effects, extra = () => ({})) =>
  writeEffects(id, (now) => ({ effects: { ...(now.effects ?? {}), ...effects }, ...extra(now) }));

const running = new Set();

export const PREPARED_POLL_MS = 5000;
export const PREPARED_WAIT_MS = 5 * 60_000;
export const SERVER_GIVE_UP_MS = 5 * 60_000 + 2 * 60_000;
async function preparedFor(externalId, { claim = null } = {}) {
  if (typeof engine?.effectsReady !== 'function') return null;
  const later = () => (claim && Date.now() - ms(claim.at) <= SERVER_GIVE_UP_MS ? { later: true } : null);
  for (let waited = 0; ; waited += PREPARED_POLL_MS) {
    let got;
    try {
      got = await engine.effectsReady(externalId);
    } catch {
      return later();
    }
    if (got?.state === 'done' || got?.state === 'applied') {
      const r = readPassResult(got.result);
      if (!r && got.state === 'applied') return { applied: true, empty: true };
      return r ? { ...r, applied: got.state === 'applied' } : later();
    }
    if (got?.state === 'none') return null;
    if (got?.state !== 'running') return later();
    if (waited >= PREPARED_WAIT_MS) return later();
    await pause(PREPARED_POLL_MS);
  }
}

export async function serverPassState(externalId) {
  if (typeof engine?.effectsReady !== 'function') throw new Error('no server pass here');
  const got = await engine.effectsReady(externalId, { peek: true });
  if (got?.state === 'running') return 'running';
  if (['none', 'done', 'applied'].includes(got?.state)) return 'over';
  throw new Error('unknown');
}

let sentBackground = null;
export async function reportBackground() {
  if (typeof engine?.setBackground !== 'function') return null;
  const on = effectsAllowed() && !engine.thinksOwn;
  const want = { on, learn: getSettings().learn === true, answers: on && answersAllowed() && getSettings().effectsAnswers !== false };
  const key = JSON.stringify(want);
  if (key === sentBackground) return null;
  try {
    await engine.setBackground(want);
    sentBackground = key;
    return want;
  } catch {
    return null;
  }
}

export const serverClaim = (rec) => rec?.effects?.state === 'checking' && rec.effects.by === 'server';

export async function runEffects(id, { force = false } = {}) {
  if (!engine || !allowed()) return { ok: false, skipped: true, why: 'off' };
  if (engine.thinksOwn) return { ok: false, skipped: true, why: 'own' };
  if (running.has(id)) return { ok: false, skipped: true, why: 'busy' };
  let rec = await getRecording(id);
  if (!rec || rec.transcript_only || !rec.summary) return { ok: false, skipped: true, why: 'empty' };
  const servers = serverClaim(rec);
  if (!force) {
    let since = getSettings().effectsSince;
    if (!since && rec.recorded_at) {
      const now = Date.now();
      since = now - ms(rec.recorded_at) > DAY_MS ? new Date(now).toISOString() : rec.recorded_at;
      updateSettings({ effectsSince: since });
    }
    if (!since || !eligible(servers ? { ...rec, effects: null } : rec, { since })) return { ok: false, skipped: true, why: 'seen' };
  }
  running.add(id);
  try {
    const transcript = await transcriptFor(id);
    const segments = (transcript?.segments ?? [])
      .map((s) => ({ speaker: s.speaker ?? null, text: String(s.text ?? '') })).filter((s) => s.text.trim());
    if (!segments.length) return { ok: false, skipped: true, why: 'empty' };
    let waited = null;
    if (servers) {
      waited = await preparedFor(rec.external_id, { claim: rec.effects });
      if (waited?.later) return { ok: false, skipped: true, why: 'later' };
      const there = await claimInAccount(id);
      if (!there) return { ok: false, skipped: true, why: 'later' };
      rec = await getRecording(id);
      if (there === 'settled') {
        if (!(rec?.effects?.state === 'failed' && (rec.effects.tries ?? 0) < MAX_TRIES)) {
          return rec?.effects?.state === 'done' ? { ok: true, applied: true } : { ok: false, skipped: true, why: 'busy' };
        }
        waited = null;
      } else if (!serverClaim(rec) || (waited?.applied && waited.empty)) {
        return { ok: false, skipped: true, why: !serverClaim(rec) ? 'busy' : 'later' };
      } else if (waited) {
        waited = { ...waited, applied: false };
      }
    }
    const tries = (rec.effects?.tries ?? 0) + (rec.effects?.state === 'checking' && !servers ? 1 : 0);
    const claimFrom = (r) => {
      const { by: _by, ...before } = r.effects ?? {};
      return updateRecording(id, { effects: { ...before, state: 'checking', at: new Date().toISOString(), tries, why: null } },
        { expected: r.updated_at, reason: 'Mullo AI' });
    };
    let claim = await claimFrom(rec);
    if (!claim.ok && servers) {
      const fresh = await getRecording(id);
      if (serverClaim(fresh)) { rec = fresh; claim = await claimFrom(fresh); }
    }
    if (!claim.ok) return { ok: false, skipped: true, why: 'busy' };
    const prepared = servers ? waited
      : !force && rec.source === 'watch' && rec.external_id ? await preparedFor(rec.external_id) : null;
    if (prepared?.empty) {
      await writeEffects(id, () => ({ effects: rec.effects ?? null }));
      return { ok: false, skipped: true, why: 'applied' };
    }
    let [actions, recordings] = await Promise.all([listActions(), listRecordings()]);
    const inWatchThread = !prepared && Boolean(rec.thread_parent) && !unlinkedFrom(rec).length;
    const threadNow = async () => {
      const parent = threadParentOf(rec.thread_parent, recordings.filter((r) => r.id !== id));
      return { parent, prior: parent ? await threadPrior(parent.id, id) : null };
    };
    let { parent, prior } = inWatchThread ? await threadNow() : { parent: null, prior: null };
    const yes = !prepared && !parent && saidYes(rec) ? recordings.find((r) => r.id === rec.effects.filing.follows.id && !r.deleted_at) ?? null : null;
    parent ??= yes;
    if (inWatchThread && (!parent || (rec.thread_claude === true && !prior?.result?.body))) {
      await pullForThread();
      [actions, recordings] = await Promise.all([listActions(), listRecordings()]);
      ({ parent, prior } = await threadNow());
    }
    const mine = actions.filter((a) => a.recording_id === id);
    const own = mine.map((a) => a.label);
    const tasks = prepared ? prepared.tasks
      : pickCandidates(actions, recordings, rec, `${segments.map((s) => s.text).join(' ')} ${summaryLines(rec).join(' ')}`);
    const heads = headlinesFor(recordings, rec);
    let picked = prepared ? prepared.picked : parent ? threadPick(parent, {
      claude: !yes && replyToClaude({ answered: Boolean(prior?.result?.body), segments }), segments }) : null;
    if (parent && picked?.kind === 'request' && !(rec.effects?.filing?.state && rec.effects.filing.state !== 'waiting')) {
      await fileAutoRequest({ ...rec, effects: { filing: filingOf(picked, withThreadFollows(null, parent)) } }).catch(() => null);
    }
    let pickErr = null;
    if (!prepared && !parent && heads.length) {
      try {
        picked = await engine.effects({
          stage: 'pick', note: { id, title: rec.title ?? '', date: rec.local_date ?? null, segments },
          headlines: heads, facts: memoryToSend(getSettings()), today: localDate(),
        });
        picked = withWholeWords(picked, segments);
      } catch (err) {
        if (notNow(err) || REFUSED.has(err?.code) || REFUSED_STATUS.has(err?.status)) pickErr = err;
      }
    }
    const threadIds = prepared ? null : threadIdsOf(recordings.filter((r) => r.id !== id));
    const candidates = prepared ? [] : candidatesFor(withSeparated(picked, recordings.filter((r) => r.id !== id), heads), recordings, actions, threadIds);
    let out;
    try {
      if (pickErr) throw pickErr;
      out = prepared ? prepared.out : withThreadFollows(await engine.effects({
        note: { id, title: rec.title ?? '', date: rec.local_date ?? null, summary: summaryLines(rec), tasks: own, segments, own: ownForRepeats(mine) },
        tasks, today: localDate(), ...(candidates.length ? { candidates } : {}),
        ...(getSettings().learn ? { learn: true, facts: memoryToSend(getSettings()), doc: docForPass(getSettings().memoryDoc), claude: await claudeAnswers(id) } : {}),
        repeats: true,
        ...(parent ? { ...(partialsOn() ? { partials: true } : {}), thread: threadIds(parent.id), about: aboutOf(recordings)(parent.id) ?? (parent.transcript_only ? '' : parent.title ?? '') } : {}),
        maybe: true,
        names: true,
      }), parent);
    } catch (err) {
      if (notNow(err)) {
        const prev = rec.effects ? { ...rec.effects, ...(rec.effects.state === 'checking' ? { state: 'failed', tries } : {}) } : null;
        await writeEffects(id, () => ({ effects: prev }));
        return { ok: false, error: String(err?.message ?? err), later: true };
      }
      const refused = REFUSED.has(err?.code) || REFUSED_STATUS.has(err?.status);
      await mark(id, refused
        ? { state: 'skipped', at: new Date().toISOString(), why: err?.code ?? `refused_${err?.status ?? ''}` }
        : { state: 'failed', at: new Date().toISOString(), tries: tries + 1, why: String(err?.message ?? err).slice(0, 200) });
      return { ok: false, error: String(err?.message ?? err), refused };
    }
    const at = new Date().toISOString();
    const { effects, fresh, learned, questions } = passCards({ before: rec.effects, picked, out, tasks, mine, at, tries });
    const saved = await mark(id, effects, (now) => {
      const answers = answersWith(now.answers, questions, prepared?.answers, at);
      const mineNow = filingAnswered(now.effects?.filing) || (maybeAnswered(now.effects) && !maybeAnswered(rec.effects))
        ? { effects: { ...now.effects, ...effects, filing: now.effects.filing, maybe: maybeAnswered(now.effects) ? now.effects.maybe : null } } : {};
      return { ...mineNow, ...(answers ? { answers } : {}) };
    });
    if (!saved.ok) return { ok: false, error: saved.error ?? 'Could not save what Mullo AI found.' };
    if (effects?.filing?.kind === 'request') await fileAutoRequest(await getRecording(id)).catch(() => null);
    let closed = 0;
    const auto = getSettings().effectsAutoClose && !prepared?.applied;
    if (auto) for (const p of fresh.filter((x) => x.sure)) closed += (await applyProposal(id, p.id, { auto: true })).closed ?? 0;
    if (keepsMemory() && !prepared?.applied) {
      for (const x of learned.filter(appliesByItself)) await learnFact(id, x.id, 'keep', { auto: true });
    }
    if (partialsOn()) await applyPartials(id).catch(() => null);
    await applyNames(id).catch(() => null);
    const after = (await getRecording(id))?.effects?.proposals ?? [];
    emit('effects', { id, waiting: after.filter((p) => p.state === 'waiting').length, closed });
    return { ok: true, proposals: after, closed };
  } finally {
    running.delete(id);
  }
}

export const BY_ITSELF_WITHIN = 2 * DAY_MS;
export const leftToDevice = (rec, now = Date.now()) => rec?.effects?.state === 'done'
  && (rec.effects.auto === 'device' || (rec.effects.auto === 'done' && pendingTake(rec.id)))
  && now - ms(rec.effects.at) <= BY_ITSELF_WITHIN;
export const leftNotes = (recordings, now = Date.now()) => recordings.filter((r) => leftToDevice(r, now)).sort(newestFirst).map((r) => r.id);
export async function byItselfLeft(id) {
  if (!effectsAllowed()) return { ok: false, skipped: true, why: 'off' };
  if (!leftToDevice(await getRecording(id))) return { ok: false, skipped: true, why: 'seen' };
  const taken = await takeLeftInAccount(id);
  if (taken !== true) return { ok: false, skipped: true, why: taken === false ? 'seen' : 'offline' };
  const rec = await getRecording(id);
  const s = getSettings();
  let closed = 0;
  if (s.effectsAutoClose) {
    for (const p of (rec.effects.proposals ?? []).filter((x) => x.state === 'waiting' && x.sure && !x.closed?.length)) {
      closed += (await applyProposal(id, p.id, { auto: true })).closed ?? 0;
    }
  }
  if (keepsMemory(s)) {
    for (const x of (rec.effects.learned ?? []).filter(appliesByItself)) await learnFact(id, x.id, 'keep', { auto: true });
  }
  if (partialsOn()) await applyPartials(id).catch(() => null);
  const after = (await getRecording(id))?.effects?.proposals ?? [];
  emit('effects', { id, waiting: after.filter((p) => p.state === 'waiting').length, closed });
  return { ok: true, closed };
}

export async function applyPartials(recId) {
  const rec = await getRecording(recId);
  const waiting = (rec?.effects?.partials ?? []).filter((x) => x.state === 'waiting');
  let changed = 0;
  for (const x of waiting) {
    const task = await getAction(x.task_id);
    const batch = newId();
    let patch;
    if (!task || !OPEN_TASK.has(task.status) || task.label !== x.label) patch = { state: 'stale' };
    else {
      const res = await renameAction(task, x.left, { reason: `Mullo AI: still owed, from "${rec.title ?? 'a note'}"`, batch });
      if (res?.ok === false) { patch = { state: 'stale' }; }
      else {
        changed += 1;
        const line = task.recording_id ? await addNoteUpdate(task.recording_id, `${x.said} - ${x.left}`, { by: 'mullo-ai', batch, link: recId }) : null;
        patch = { state: 'changed', changed_at: new Date().toISOString(), undo: { batch, ...(line?.ok ? { line: { note_id: task.recording_id, id: line.update.id } } : {}) } };
      }
    }
    await writeEffects(recId, (now) => ({
      effects: { ...now.effects, partials: (now.effects?.partials ?? []).map((p) => (p.id === x.id ? { ...p, ...patch } : p)) },
    }), { batch });
  }
  if (changed) emit('effects', { id: recId, changed });
  return { ok: true, changed };
}

export const namesLeft = (recordings, now = Date.now()) => recordings
  .filter((r) => (r.effects?.names ?? []).some((x) => x.state === 'waiting') && now - ms(r.effects.at) <= BY_ITSELF_WITHIN).map((r) => r.id);
const naming = new Set();
export async function applyNames(recId) {
  if (naming.has(recId)) return { ok: true, changed: 0 };
  naming.add(recId);
  try {
    const rec = await getRecording(recId);
    const waiting = (rec?.effects?.names ?? []).filter((x) => x.state === 'waiting');
    if (!waiting.length || rec.effects.state !== 'done') return { ok: true, changed: 0 };
    const linked = rec.effects.filing?.state !== 'not_this';
    const mine = linked ? (await listActions()).filter((a) => a.recording_id === recId) : [];
    let changed = 0;
    const states = new Map();
    for (const x of waiting) {
      const task = nameTarget(mine, x);
      const res = task ? await renameAction(task, x.to, { reason: NAMED_REASON }) : null;
      if (res?.ok) changed += 1;
      states.set(x.from, res?.ok || mine.some((a) => a.label === x.to) ? 'changed' : 'stale');
    }
    await writeEffects(recId, (now) => ({
      effects: { ...now.effects, names: (now.effects?.names ?? []).map((n) => (n.state === 'waiting' && states.has(n.from) ? { ...n, state: states.get(n.from) } : n)) },
    }));
    if (changed) emit('effects', { id: recId, changed });
    return { ok: true, changed };
  } finally {
    naming.delete(recId);
  }
}

export async function undoPartial(recId, partialId) {
  const rec = await getRecording(recId);
  const x = rec?.effects?.partials?.find((p) => p.id === partialId);
  if (!x || x.state !== 'changed') return { ok: false, error: 'Already handled.' };
  const task = await getAction(x.task_id);
  if (task && task.label === x.left) {
    const res = await renameAction(task, x.label, { reason: 'Undo: Mullo AI\'s change', batch: x.undo?.batch });
    if (res?.ok === false) return { ok: false, error: 'That to-do changed meanwhile.' };
  }
  const line = x.undo?.line;
  if (line) {
    const note = await getRecording(line.note_id);
    if (note) await removeNoteUpdate(note, line.id, { reason: 'Undo: Mullo AI\'s change', batch: x.undo?.batch });
  }
  return writeEffects(recId, (now) => ({
    effects: { ...now.effects, partials: (now.effects?.partials ?? []).map((p) => (p.id === partialId ? { ...p, state: 'undone' } : p)) },
  }));
}

export const FILING_ANSWERS = new Set(['not_this', 'kept']);
export async function answerFiling(recId, answer) {
  if (!FILING_ANSWERS.has(answer)) return { ok: false, error: 'Unknown answer.' };
  const rec = await getRecording(recId);
  if (!rec?.effects?.filing) return { ok: false, error: 'Already handled.' };
  const res = await writeEffects(recId, (now) => ({ effects: { ...now.effects, filing: { ...now.effects.filing, state: answer, answered_at: new Date().toISOString() } } }));
  if (res?.ok !== false && answer === 'not_this' && rec.effects.filing.kind === 'request') await cancelAutoRequest(recId).catch(() => false);
  return res;
}

const saidYes = (rec) => rec?.effects?.maybe?.state === 'yes' && rec.effects.filing?.kind === 'follow_up'
  && rec.effects.filing.state === 'kept' && rec.effects.filing.follows?.id === rec.effects.maybe.id;
export async function answerMaybe(recId, answer) {
  if (answer !== 'yes' && answer !== 'no') return { ok: false, error: 'Unknown answer.' };
  const m = (await getRecording(recId))?.effects?.maybe;
  if (m?.state !== 'waiting') return { ok: false, error: 'Already handled.' };
  if (answer === 'yes' && !(await getRecording(m.id))) return { ok: false, error: 'That note was deleted.' };
  let taken = false;
  const at = new Date().toISOString();
  const res = await writeEffects(recId, (now) => {
    const q = now.effects?.maybe;
    taken = q?.state === 'waiting' && q.id === m.id;
    if (!taken) return { effects: now.effects ?? null };
    return { effects: { ...now.effects, maybe: { ...q, state: answer, answered_at: at },
      ...(answer === 'yes' ? { filing: { kind: 'follow_up', state: 'kept', answered_at: at, follows: { id: q.id, title: q.title, date: q.date, said: q.said } } } : {}) } };
  });
  if (res?.ok === false) return res;
  if (!taken) return { ok: false, error: 'Already handled.' };
  return { ok: true, checked: answer === 'yes' ? runEffects(recId, { force: true }).catch(() => null) : Promise.resolve(null) };
}

export async function answerRelated(recId, which) {
  if (which !== 'also') return answerFiling(recId, 'not_this');
  const rec = await getRecording(recId);
  if (!rec?.effects?.filing?.also) return { ok: false, error: 'Already handled.' };
  return writeEffects(recId, (now) => ({ effects: { ...now.effects, filing: { ...now.effects.filing, also: { ...now.effects.filing.also, state: 'not_this', answered_at: new Date().toISOString() } } } }));
}

export const keepsMemory = (s = getSettings()) => s.memoryKeep !== false && s.learn === true;
const appliesByItself = (x) => x.state === 'waiting' && !x.suggest;

async function claudeAnswers(id) {
  try {
    return (await requestsFor(id)).map((r) => r.result?.body).filter((b) => typeof b === 'string' && b.trim()).slice(-3);
  } catch {
    return [];
  }
}

export async function learnFact(recId, factId, answer, { auto = false } = {}) {
  const rec = await getRecording(recId);
  const x = rec?.effects?.learned?.find((l) => l.id === factId);
  if (!x) return { ok: false, error: 'Already handled.' };
  let patch;
  if (answer === 'keep') {
    if (x.state !== 'waiting') return { ok: false, error: 'Already handled.' };
    const out = editMemory(editOf(x), {
      by: x.by === 'claude' ? 'claude' : 'mullo', from_note: recId, said: x.said || null, note_title: rec.title ?? null, mayTouchYours: !auto,
    });
    patch = x.op ? keptEdit(out.result, { auto, change: out.change?.id ?? null }) : keptFact(out.result === 'added' ? 'added' : out.result === 'full' ? 'full' : 'already', auto);
  } else if (answer === 'no') {
    if (x.state !== 'waiting') return { ok: false, error: 'Already handled.' };
    patch = { state: 'no' };
  } else if (answer === 'undo') {
    if (x.state !== 'added') return { ok: false, error: 'Already handled.' };
    undoLearned(x);
    patch = { state: 'no', undone: true };
  } else return { ok: false, error: 'Unknown answer.' };
  const res = await writeEffects(recId, (now) => ({
    effects: { ...now.effects, learned: (now.effects?.learned ?? []).map((l) => (l.id === factId ? { ...l, ...patch } : l)) },
  }));
  return res.ok ? { ok: true, full: patch.full === true, state: patch.state ?? x.state } : res;
}

function undoLearned(x) {
  if (x.change && undoMemoryChange(x.change) === 'undone') return;
  const lines = getSettings().memoryDoc.lines;
  const find = (t) => lines.find((l) => l.text.toLocaleLowerCase() === String(t ?? '').toLocaleLowerCase());
  const op = x.op ?? 'add';
  if (op === 'add') removeMemory(x.text ?? x.fact);
  else if (op === 'change') {
    const now = find(x.text);
    if (now && x.before) editMemory({ op: 'change', line: now.id, text: x.before }, { by: 'you', mayTouchYours: true });
  } else if (op === 'remove' && x.before) addMemory(x.before, { by: 'you', section: x.section });
}

const OPEN_TASK = new Set(['open', 'in_progress']);
export function ownForRepeats(mine) {
  return mine.filter((a) => OPEN_TASK.has(a.status) && a.due_date && !a.repeat)
    .map((a) => ({ id: a.id, label: a.label, due_date: a.due_date, due_time: a.due_time ?? null }));
}

export async function answerRepeat(recId, repeatId, answer) {
  const rec = await getRecording(recId);
  const x = rec?.effects?.repeats?.find((r) => r.id === repeatId);
  if (!x) return { ok: false, error: 'Already handled.' };
  let patch;
  if (answer === 'yes' || answer === 'undo') {
    if ((answer === 'yes') !== (x.state === 'waiting') || (answer === 'undo' && x.state !== 'set')) return { ok: false, error: 'Already handled.' };
    const task = await getAction(x.task_id);
    if (!task) return { ok: false, error: 'That task is gone.' };
    const res = await setActionRepeat(task, answer === 'yes' ? x.repeat : null);
    if (!res.ok) return res;
    patch = answer === 'yes' ? { state: 'set', set_at: new Date().toISOString() } : { state: 'no', undone: true };
  } else if (answer === 'no') {
    if (x.state !== 'waiting') return { ok: false, error: 'Already handled.' };
    patch = { state: 'no' };
  } else return { ok: false, error: 'Unknown answer.' };
  const res = await writeEffects(recId, (now) => ({
    effects: { ...now.effects, repeats: (now.effects?.repeats ?? []).map((r) => (r.id === repeatId ? { ...r, ...patch } : r)) },
  }));
  if (res.ok) emit('watch-refresh', { id: recId });
  return res.ok ? { ok: true, state: patch.state } : res;
}

export function followUpsOf(recordings, id) {
  return recordings
    .filter((r) => r.id !== id && r.effects?.filing?.kind === 'follow_up' && r.effects.filing.follows?.id === id
      && r.effects.filing.state !== 'not_this')
    .sort((a, b) => -newestFirst(a, b))
    .map((r) => ({ id: r.id, title: r.title ?? '', date: r.local_date ?? null }));
}

export function relatedRefs(rec) {
  const f = rec?.effects?.filing;
  if (f?.kind !== 'related') return [];
  return [
    f.state !== 'not_this' && f.follows?.id ? { which: 'main', id: f.follows.id, title: f.follows.title ?? '', date: f.follows.date ?? null, said: f.follows.said ?? '' } : null,
    f.also?.id && f.also.state !== 'not_this' ? { which: 'also', id: f.also.id, title: f.also.title ?? '', date: f.also.date ?? null, said: f.also.said ?? '' } : null,
  ].filter(Boolean);
}
export function relatedOf(recordings, id) {
  return recordings
    .filter((r) => r.id !== id)
    .sort((a, b) => -newestFirst(a, b))
    .flatMap((r) => relatedRefs(r).filter((x) => x.id === id).map((x) => ({ id: r.id, title: r.title ?? '', date: r.local_date ?? null, said: x.said, which: x.which })));
}

export function relatedIds(recordings) {
  const ids = new Set();
  for (const r of recordings) {
    for (const x of relatedRefs(r)) {
      if (!recordings.some((y) => y.id === x.id)) continue;
      ids.add(r.id);
      ids.add(x.id);
    }
  }
  return ids;
}

const THREAD_IDS = 200;
export function threadIdsOf(recordings) {
  const of = new Map();
  for (const list of threadsOf(recordings).values()) {
    const ids = list.map((r) => r.id).slice(-THREAD_IDS);
    for (const r of list) of.set(r.id, ids);
  }
  return (noteId) => of.get(noteId) ?? [noteId];
}

export function threadsOf(recordings) {
  const byId = new Map(recordings.map((r) => [r.id, r]));
  const parentOf = (r) => {
    const f = r.effects?.filing;
    const id = (f?.kind === 'follow_up' || f?.kind === 'request') && f.state !== 'not_this' ? f.follows?.id : null;
    return id && id !== r.id && byId.has(id) ? id : null;
  };
  const rootOf = (r) => {
    const path = [r];
    for (;;) {
      const up = parentOf(path.at(-1));
      if (!up) return path.at(-1).id;
      const at = path.findIndex((x) => x.id === up);
      if (at >= 0) return path.slice(at).reduce((a, b) => (b.recorded_at < a.recorded_at ? b : a)).id;
      path.push(byId.get(up));
    }
  };
  const threads = new Map();
  for (const r of recordings) {
    const root = rootOf(r);
    if (!threads.has(root)) threads.set(root, []);
    threads.get(root).push(r);
  }
  for (const list of threads.values()) list.sort((a, b) => (a.recorded_at < b.recorded_at ? -1 : 1));
  return threads;
}

function setProposal(recId, proposalId, patch, batch) {
  return writeEffects(recId, (now) => ({
    effects: { ...now.effects, proposals: (now.effects?.proposals ?? []).map((p) => (p.id === proposalId ? { ...p, ...patch } : p)) },
  }), { batch });
}

export async function applyProposal(recId, proposalId, { auto = false, taskIds = null, end = false } = {}) {
  const rec = await getRecording(recId);
  const p = rec?.effects?.proposals?.find((x) => x.id === proposalId);
  if (!p || p.state !== 'waiting') return { ok: false, error: 'Already handled.' };
  const targets = proposalTargets(p, taskIds);
  if (!targets.length) return { ok: false, closed: 0, error: 'Already handled.' };
  const title = p.from ? `${rec.title ?? 'a note'} (${p.from}'s answer)` : rec.title ?? 'a note';
  const since = closeSince(rec, p, auto);
  const batch = newId();
  const reason = closeReason(title);
  const done = [];
  const moved = new Map();
  const ended = [];
  const ends = end && !auto && p.status === 'cancelled';
  for (const t of targets) {
    const a = await getAction(t.id);
    if (!mayClose(a, since)) continue;
    const res = await setActionStatus(a, p.status, { reason, batch, end: ends });
    if (!res.ok) continue;
    done.push(a);
    if (res.next) moved.set(a.id, res.next);
    else if (ends && a.repeat) ended.push(a.id);
  }
  if (!done.length) return { ok: false, closed: 0, error: 'Those tasks changed since, so nothing was closed.' };
  const lines = [];
  for (const noteId of lineNotes(p, done)) {
    if (noteId === recId) continue;
    const res = await addNoteUpdate(noteId, answeredLine(title, p.said), { by: 'mullo-ai', batch, link: recId });
    if (res.ok) lines.push({ note_id: noteId, id: res.update.id, batch });
  }
  const { patch, all } = closedProposal(p, { done, lines, batch, auto, taskIds, moved, ended });
  const saved = await setProposal(recId, proposalId, patch, batch);
  if (!saved.ok) {
    return { ok: false, closed: done.length, batch, error: 'The tasks were closed, but this note changed meanwhile. Undo it in Activity.' };
  }
  const skipped = p.status === 'cancelled' ? moved.size : 0;
  emit('watch-refresh', { id: recId });
  return { ok: true, closed: done.length, batch, all, skipped, ended: ended.length, ...(moved.size === 1 ? { next: [...moved.values()][0] } : {}) };
}

export async function dismissProposal(recId, proposalId) {
  const res = await writeEffects(recId, (now) => ({
    effects: { ...now.effects, proposals: (now.effects?.proposals ?? []).map((p) => {
      if (p.id !== proposalId) return p;
      if (!p.closed?.length) return { ...p, state: 'dismissed' };
      return { ...p, state: 'closed', dismissed: p.tasks.map((t) => t.id).filter((id) => !p.closed.includes(id)) };
    }) },
  }));
  return res?.ok ? { ok: true } : { ok: false, error: res?.error ?? 'Could not save that - try again.' };
}

export async function dismissProposalTask(recId, proposalId, taskId) {
  const res = await writeEffects(recId, (now) => ({
    effects: { ...now.effects, proposals: (now.effects?.proposals ?? []).map((p) => {
      if (p.id !== proposalId || p.state !== 'waiting') return p;
      const dismissed = [...new Set([...(p.dismissed ?? []), taskId])];
      const left = (p.tasks ?? []).filter((t) => !(p.closed ?? []).includes(t.id) && !dismissed.includes(t.id));
      if (left.length) return { ...p, dismissed };
      return { ...p, dismissed, state: p.closed?.length ? 'closed' : 'dismissed' };
    }) },
  }));
  if (res?.ok) emit('watch-refresh', { id: recId });
  return res?.ok ? { ok: true } : { ok: false, error: res?.error ?? 'Could not save that - try again.' };
}

export async function undoProposal(recId, proposalId, { batch: only = null } = {}) {
  const rec = await getRecording(recId);
  const p = rec?.effects?.proposals?.find((x) => x.id === proposalId);
  if (!p?.undo || !['closed', 'closed_auto', 'waiting'].includes(p.state)) return { ok: false, error: 'Nothing to undo.' };
  const mine = (x) => !only || x.batch === only;
  const tasks = p.undo.tasks.filter(mine);
  const linesGo = p.undo.lines.filter(mine);
  if (!tasks.length && !linesGo.length) return { ok: false, error: 'Nothing to undo.' };
  const batch = newId();
  const reason = `Mullo AI: undone (answered in ${rec.title ?? 'a note'})`;
  let kept = 0;
  for (const t of tasks) {
    const a = await getAction(t.id);
    if (t.next) {
      if (!a || !OPEN_TASK.has(a.status) || a.due_date !== t.next) { kept += 1; continue; }
      const res = await setActionDue(a, t.due_date ?? null, { reason, batch });
      if (!res.ok) kept += 1;
      continue;
    }
    if (!a || a.status !== p.status) { kept += 1; continue; }
    const res = await setActionStatus(a, t.status, { reason, batch });
    if (!res.ok) kept += 1;
  }
  for (const line of linesGo) {
    for (let tries = 0; tries < 2; tries++) {
      const note = await getRecording(line.note_id);
      if (!note || (await removeNoteUpdate(note, line.id, { reason, batch })).ok) break;
    }
  }
  const gone = new Set(tasks.map((t) => t.id));
  const restTasks = p.undo.tasks.filter((x) => !mine(x));
  const restLines = p.undo.lines.filter((x) => !mine(x));
  const closed = (p.closed ?? []).filter((id) => !gone.has(id));
  const dismissed = p.dismissed?.length ? p.dismissed : null;
  const undone_at = new Date().toISOString();
  const patch = closed.length
    ? { state: 'waiting', closed, undo: { tasks: restTasks, lines: restLines }, dismissed, undone_at }
    : { state: dismissed ? 'dismissed' : 'waiting', batch: null, closed: null, undo: null, dismissed, undone_at };
  const saved = await setProposal(recId, proposalId, patch, batch);
  if (!saved.ok) return { ok: false, error: saved.error ?? 'The note changed meanwhile - try again.' };
  return { ok: true, kept };
}
