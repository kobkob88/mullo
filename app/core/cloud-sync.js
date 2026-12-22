import { db, setWriteHook } from './db.js';
import { disk } from './disk.js';
import { emit } from './bus.js';
import { account } from './account.js';
import { setRemoteAudio } from './files.js';
import { syncMemory, watchMemory, forgetMemorySync } from './memory-sync.js';
import { syncPhoto, watchPhoto, forgetPhotoSync } from './photo-sync.js';
import { syncAgentResults } from './agent-sync.js';
import { COLUMNS, toServerRow, fromServerRow } from './server-rows.js';
import { QUEUE, AUDIO, STUCK, LINK, LAST, BASE, CLASHES, PULLED, AUDIO_GONE, JOINED, SERVER, cursorName } from './cloud/keys.js';
import { ORDER, link, linkState, serverStep, onServer, heldBack, forgetStep } from './cloud/link.js';
import { queue, bump, enqueue, enqueueAudio, retryStuck, waitingKeys, takeAgain } from './cloud/queue.js';
import { Refused, call } from './cloud/transport.js';
import { clashes } from './cloud/conflicts.js';
import { pullAll, lastPullAt, isPulling, PULL_EVERY_MS } from './cloud/pull.js';
import { pushRows, pushAudio, dropAccountAudio } from './cloud/push.js';
import { HELD_AGAIN_MS, wasHeldForServer, clearHeldForServer } from './cloud/server-claim.js';
import { joinedCount, giveForeignNewIds } from './cloud/adoption.js';

export { COLUMNS, toServerRow, fromServerRow };
export { ORDER, NEEDS, link, SCHEMA_STEP, serverStep, stepKnown, onServer, linkState } from './cloud/link.js';
export { chunks } from './cloud/queue.js';
export { plainWhy } from './cloud/transport.js';
export { clashes } from './cloud/conflicts.js';
export { settledCursor } from './cloud/pull.js';
export { CLAIM_GIVE_UP_MS, usePassState, claimInAccount, pendingTake, takeLeftInAccount } from './cloud/server-claim.js';
export { accountNote, deletedInAccount, joinedCount } from './cloud/adoption.js';

const notifyCloud = () => emit('cloud', status());

function forgetAccountAudio(ids) {
  if (!ids.length) return;
  const gone = disk.get(AUDIO_GONE, {});
  const up = disk.get(AUDIO, {});
  for (const id of ids) { gone[id] = bump(); delete up[id]; }
  disk.set(AUDIO_GONE, gone);
  disk.set(AUDIO, up);
  syncSoon(1000);
}

export async function linkDevice() {
  const user = account().user();
  if (!user) throw new Error('Sign in first.');
  const held = link();
  if (held && held.userId !== user.id) throw new Error('This device is copying to another account.');
  const entries = [];
  for (const table of ORDER) {
    for (const row of await db.list(table)) entries.push([table, row.id, table === 'activity' ? 'append' : 'put']);
  }
  enqueue(entries);
  const files = await db.list('audio_files');
  enqueueAudio(files.filter((f) => f.storage === 'device').map((f) => f.id));
  disk.set(LINK, { userId: user.id, at: new Date().toISOString() });
  emit('cloud', status());
  syncSoon(0);
  return entries.length;
}

export function noteServer(url) {
  const before = disk.get(SERVER, null);
  if (before === (url ?? null)) return false;
  if (before !== null) forgetAccountCopy();
  disk.set(SERVER, url ?? null);
  return before !== null;
}

export function forgetAccountCopy() {
  for (const k of [LINK, QUEUE, AUDIO, STUCK, LAST, BASE, CLASHES, PULLED, JOINED, 'echo:cloud:takes']) disk.remove(k);
  for (const t of ORDER) { disk.remove(`echo:cursor:${cursorName(t)}`); disk.remove(`echo:cursor:${cursorName(t)}:id`); }
  forgetStep();
  forgetMemorySync();
  forgetPhotoSync();
}

export async function compareCounts() {
  const out = [];
  for (const table of ORDER) {
    const here = (await db.list(table)).length;
    let there = null;
    try {
      const res = await account().request(`rest/v1/${table}?select=id`, { method: 'HEAD', headers: { Prefer: 'count=exact' } });
      const total = /\/(\d+)$/.exec(res.headers.get('Content-Range') ?? '');
      if (res.ok && total) there = Number(total[1]);
    } catch {  }
    out.push({ table, here, there });
  }
  return out;
}

const ANNOUNCE = { action_items: 'tasks', recordings: 'notes' };
const ANNOUNCE_MAX = 200;
const SHOWN = ['label', 'status', 'due_date', 'due_time', 'repeat'];
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
export function phoneShows({ op, table, previous, row }) {
  if (table === 'action_items') return op === 'delete' || (previous ? SHOWN.some((k) => !same(previous[k], row?.[k])) : Boolean(row?.due_date));
  return table === 'recordings' && op === 'put' && Boolean(previous) && !same(previous.title, row?.title);
}
const written = { action_items: new Set(), recordings: new Set() };
function announcePushed() {
  const q = queue();
  const stuck = disk.get(STUCK, {});
  const out = { tasks: [], notes: [] };
  for (const [table, set] of Object.entries(written)) {
    for (const id of set) {
      if (q[`${table}:${id}`] || stuck[`${table}:${id}`]) continue;
      out[ANNOUNCE[table]].push(id);
      set.delete(id);
    }
  }
  if (out.tasks.length || out.notes.length) emit('account-pushed', out);
}

function onWrite({ op, table, id, previous, row }) {
  if (!link()) return;
  if (written[table] && written[table].size < ANNOUNCE_MAX && phoneShows({ op, table, previous, row })) written[table].add(id);
  const key = `${table}:${id}`;
  if (op === 'put' && previous && !queue()[key]) {
    const base = disk.get(BASE, {});
    if (!base[key]) disk.set(BASE, { ...base, [key]: previous });
  }
  enqueue([[table, id, op]]);
  if (table === 'audio_files' && op === 'put') {
    db.get('audio_files', id).then((f) => {
      if (f?.storage === 'device' && !disk.get(AUDIO, {})[id]) { enqueueAudio([id]); syncSoon(); }
    }).catch(() => {});
  }
  syncSoon();
}

export async function fetchAudio(fileId) {
  if (linkState() !== 'mine') return null;
  const file = await db.get('audio_files', fileId);
  if (!file || file.storage === 'removed') return null;
  const have = await db.getBlob(fileId);
  if (have) return have;
  let blob;
  try {
    const res = await call(`storage/v1/object/authenticated/audio/${file.owner_id ?? link().userId}/${fileId}`, { method: 'GET' });
    blob = await res.blob();
  } catch (err) {
    if (err instanceof Refused) return null;
    throw err;
  }
  if (!blob.type && file.mime) blob = new Blob([blob], { type: file.mime });
  await db.putBlob(fileId, blob);
  return blob;
}

export function clearClashes() {
  disk.remove(CLASHES);
  emit('cloud', status());
}

export function clearJoined() {
  disk.remove(JOINED);
  emit('cloud', status());
}

let running = null;
let timer = null;
let lastError = null;

let soonPullAfter = PULL_EVERY_MS;
export function syncSoon(ms = 4000, { pullAfterMs = PULL_EVERY_MS } = {}) {
  if (linkState() !== 'mine') return;
  clearTimeout(timer);
  soonPullAfter = Math.min(soonPullAfter, pullAfterMs);
  timer = setTimeout(() => {
    const after = soonPullAfter;
    soonPullAfter = PULL_EVERY_MS;
    syncNow({ pullAfterMs: after }).catch(() => {});
  }, ms);
}

export const ON_SCREEN_EVERY_MS = PULL_EVERY_MS;
export const FOCUS_PULL_AFTER_MS = 15_000;
const SLACK_MS = 5_000;
let onScreenTimer = null;
export function pullWhileOnScreen(onScreen = () => globalThis.document?.visibilityState === 'visible') {
  clearInterval(onScreenTimer);
  onScreenTimer = setInterval(() => {
    if (onScreen() && linkState() === 'mine' && !running) syncSoon(0, { pullAfterMs: ON_SCREEN_EVERY_MS - SLACK_MS });
  }, ON_SCREEN_EVERY_MS);
  return () => { clearInterval(onScreenTimer); onScreenTimer = null; };
}
export const syncOnFocus = () => syncSoon(1000, { pullAfterMs: FOCUS_PULL_AFTER_MS });

export function syncNow({ pull = false, pullAfterMs = PULL_EVERY_MS } = {}) {
  if (!running) {
    running = (async () => {
      if (linkState() !== 'mine') return status();
      try {
        const step = await serverStep({ fresh: pull });
        if (pull || Date.now() - lastPullAt() >= pullAfterMs) await pullAll(step, notifyCloud);
        clearHeldForServer();
        await pushRows(step, notifyCloud);
        announcePushed();
        if (wasHeldForServer()) syncSoon(HELD_AGAIN_MS);
        await syncMemory({ force: pull }).catch((err) => console.warn('Mullo Memory sync', err));
        await syncPhoto({ force: pull }).catch((err) => console.warn('Photo sync', err));
        await syncAgentResults({ step }).catch((err) => console.warn('Agent results', err));
        await pushAudio(link().userId, notifyCloud);
        await dropAccountAudio(link().userId);
        lastError = null;
        if (!waitingKeys().length && !Object.keys(disk.get(AUDIO, {})).length && !Object.keys(disk.get(AUDIO_GONE, {})).length) disk.set(LAST, new Date().toISOString());
      } catch (err) {
        lastError = err.offline ? 'Waiting for a connection' : err.signedOut ? 'Signed out' : err.message;
        if (err.later) syncSoon(60_000);
      }
      emit('cloud', status());
      return status();
    })().finally(() => {
      running = null;
      if (takeAgain()) syncSoon(0);
    });
  }
  return running;
}

export const rowInAccount = (table, id) => linkState() === 'mine' && onServer(table)
  && !queue()[`${table}:${id}`] && !disk.get(STUCK, {})[`${table}:${id}`];
export async function sendRowNow(table, id, { wait = 3000 } = {}) {
  if (linkState() !== 'mine') return false;
  const key = `${table}:${id}`;
  const gone = () => !queue()[key] && !disk.get(STUCK, {})[key];
  if (onServer(table) && gone()) return true;
  const pass = (async () => {
    await syncNow();
    if (!gone()) await syncNow();
  })().catch(() => {});
  let timer;
  await Promise.race([pass, new Promise((resolve) => { timer = setTimeout(resolve, wait); })]);
  clearTimeout(timer);
  return rowInAccount(table, id);
}

export async function agentResultsFor(recordingId) {
  if (linkState() !== 'mine') return 'off';
  try {
    return await syncAgentResults({ step: await serverStep(), recordingId });
  } catch {
    return 'later';
  }
}

export function status() {
  const stuck = disk.get(STUCK, {});
  return {
    state: linkState(),
    pending: waitingKeys().length,
    heldBack: Object.keys(queue()).filter((k) => heldBack(k)).length,
    audioPending: Object.keys(disk.get(AUDIO, {})).length,
    stuck: Object.keys(stuck).length,
    stuckReasons: [...new Set(Object.values(stuck).filter((s) => !s.foreign).map((s) => s.error))].slice(0, 3),
    foreign: Object.values(stuck).filter((s) => s.foreign).length,
    foreignNotes: Object.entries(stuck).filter(([k, s]) => s.foreign && k.startsWith('recordings:')).length,
    lastDone: disk.get(LAST, null),
    lastPulled: disk.get(PULLED, null),
    clashes: clashes().length,
    joined: joinedCount(),
    error: lastError,
    running: Boolean(running),
    pulling: isPulling(),
  };
}

export async function useForeignHere() {
  const n = await giveForeignNewIds();
  if (!n) return 0;
  emit('changed', { table: null });
  emit('cloud', status());
  syncSoon(0);
  return n;
}

export async function switchToThisAccount() {
  if (!account().user()) throw new Error('Sign in first.');
  forgetAccountCopy();
  return linkDevice();
}

export function retryNow() {
  retryStuck();
  return syncNow();
}

export function whenSignedIn() {
  if (!account().user()) return;
  if (linkState() === 'off') linkDevice().catch(() => {});
  else syncSoon(1000);
}

export function startCloudSync() {
  setWriteHook(onWrite);
  setRemoteAudio({ available: () => linkState() === 'mine', fetch: fetchAudio, forget: forgetAccountAudio });
  watchMemory(() => syncSoon(2000));
  watchPhoto(() => syncSoon(2000));
  if (linkState() === 'mine') { retryStuck(); syncSoon(1500); }
  else whenSignedIn();
}
