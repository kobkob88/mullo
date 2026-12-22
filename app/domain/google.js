import { disk } from '../core/disk.js';
import { account } from '../core/account.js';
import { link } from '../core/cloud-sync.js';
import { listActions } from './actions.js';
import { listRecordings } from './recordings.js';
import { cleanRepeat } from './repeat.js';

const ON = 'echo:google:on';
const SENT = 'echo:google:sent';
const PARTS = 'echo:google:parts';
export const BATCH = 25;

let server = null;
export function useGoogle(url) { server = url || null; }
export const googleAvailable = () => Boolean(server);

const me = () => account().user()?.id ?? null;
export const googleOn = () => Boolean(me()) && disk.get(ON, null) === me();

function fromLine(label, recordingTitle) {
  if (!recordingTitle) return 'From Mullo';
  if (/\p{Script=Hebrew}/u.test(label)) return `מתוך "${recordingTitle}" ב-Mullo`;
  if (/[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}]/u.test(label)) return `"${recordingTitle}" · Mullo`;
  return `From "${recordingTitle}" in Mullo`;
}

export function payloadFor(action, recordingTitle) {
  const notes = [action.context, fromLine(String(action.label ?? ''), recordingTitle)]
    .map((s) => String(s ?? '').trim()).filter(Boolean).join('\n\n');
  return {
    id: action.id,
    title: String(action.label ?? '').trim(),
    notes,
    due: action.due_date || null,
    ...(action.due_date && action.due_time ? { time: action.due_time, tz: Intl.DateTimeFormat().resolvedOptions().timeZone } : {}),
    ...(repeatOf(action) ? { repeat: repeatOf(action) } : {}),
    done: action.status === 'done',
    gone: action.status === 'cancelled',
  };
}
const repeatOf = (action) => (action.due_date ? cleanRepeat(action.repeat, action.repeat?.start) : null);

export const fingerprint = (p) => JSON.stringify([p.title, p.notes, p.due, p.done, p.gone, ...(p.time ? [p.time, p.tz] : []), ...(p.repeat ? [p.repeat] : [])]);

export function planPush(actions, sent, titleOf = () => '') {
  const out = [];
  const here = new Set();
  for (const a of actions) {
    here.add(a.id);
    const p = payloadFor(a, titleOf(a.recording_id));
    const before = sent[a.id];
    if (before === undefined) { if (!p.done && !p.gone) out.push(p); }
    else if (before !== fingerprint(p)) out.push(p);
  }
  for (const id of Object.keys(sent)) if (!here.has(id)) out.push({ id, title: '', notes: '', due: null, done: false, gone: true });
  return out;
}

export function applyResults(sent, items, results) {
  const next = { ...sent };
  const ok = new Set(results.filter((r) => r.ok).map((r) => r.id));
  for (const p of items) {
    if (!ok.has(p.id)) continue;
    if (p.gone) delete next[p.id];
    else next[p.id] = fingerprint(p);
  }
  return next;
}

function sentFor(user) {
  const s = disk.get(SENT, null);
  return s?.user === user && s.items && typeof s.items === 'object' ? s.items : {};
}

function forgetHere() {
  disk.remove(ON);
  disk.remove(SENT);
  disk.remove(PARTS);
}

export const calendarOn = () => googleOn() && String(disk.get(PARTS, null) ?? 'calendar').split('+').includes('calendar');

export const partsKey = (s) => [s?.calendar ? 'calendar' : null, s?.tasks ? 'tasks' : null].filter(Boolean).join('+');

let last = null;
export const lastGoogleSync = () => last;

let running = null;
export function syncGoogle() {
  if (!running) running = pass().finally(() => { running = null; });
  return running;
}

export const tasksAreMine = (user, linked) => Boolean(user && linked?.userId === user);

async function pass() {
  const user = me();
  if (!server || !user || !googleOn()) return last;
  const linked = link();
  if (!tasksAreMine(user, linked)) {
    last = { at: Date.now(), sent: 0, failed: 0, error: linked?.userId
      ? 'This device holds another Mullo account\'s notes, so its tasks aren\'t sent to your Google account.'
      : 'Tasks go to Google once this device syncs with your account (Settings, Account).' };
    return last;
  }
  const [actions, recordings] = await Promise.all([listActions(), listRecordings()]);
  const titles = new Map(recordings.map((r) => [r.id, r.title]));
  let sent = sentFor(user);
  const todo = planPush(actions, sent, (id) => titles.get(id) ?? '');
  let done = 0;
  let failed = 0;
  try {
    for (let i = 0; i < todo.length; i += BATCH) {
      const items = todo.slice(i, i + BATCH);
      const { results = [] } = await account().server(server, '/api/google/push', { items });
      sent = applyResults(sent, items, results);
      disk.set(SENT, { user, items: sent });
      done += results.filter((r) => r.ok).length;
      failed += results.filter((r) => !r.ok).length;
    }
    last = { at: Date.now(), sent: done, failed, error: failed ? 'Some tasks didn\'t reach Google. Mullo tries again later.' : null };
  } catch (err) {
    if (err.code === 'google_not_connected') forgetHere();
    last = { at: Date.now(), sent: done, failed, error: err.offline ? null : err.message, offline: Boolean(err.offline), gone: err.code === 'google_gone' };
  }
  return last;
}

let timer = null;
export function googleSoon(ms = 3000) {
  if (!server || !googleOn()) return;
  clearTimeout(timer);
  timer = setTimeout(() => { syncGoogle().catch(() => {}); }, ms);
}

export async function googleStatus() {
  const user = me();
  if (!server || !user) return { ready: false, connected: false };
  const s = await account().server(server, '/api/google');
  if (s.connected) {
    if (disk.get(ON, null) !== user) { disk.set(ON, user); disk.remove(SENT); }
    if (disk.get(PARTS, null) !== partsKey(s)) { disk.remove(SENT); disk.set(PARTS, partsKey(s)); }
  } else if (disk.get(ON, null) !== null) forgetHere();
  return s;
}

export async function connectGoogle(back, want) {
  const { url } = await account().server(server, '/api/google/start', { back, want });
  return url;
}

export async function disconnectGoogle(what) {
  const { connected } = await account().server(server, '/api/google/disconnect', { what });
  if (!connected) { forgetHere(); last = null; }
}
