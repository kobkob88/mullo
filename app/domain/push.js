import { mulloAccount } from '../core/account.js';
import { disk } from '../core/disk.js';
import { getSettings } from '../core/settings.js';
import { localDate } from '../core/dates.js';
import { APP_VERSION } from '../core/version.js';
import { pushOnPhone, pushInfo, appBuild } from '../core/native.js';
import { on as onBus } from '../core/bus.js';

export const TELL_EVERY_MS = 20_000;
export const TELL_GAP_MS = 60_000;
export const TELL_NONE_MS = 30 * 60_000;
export const TELL_SOON_MS = 5 * 60_000;
export const TELL_MAX = 40;
export function tellPhones({ send, on = () => true, timers = globalThis } = {}) {
  const held = { tasks: new Set(), notes: new Set() };
  let timer = null;
  let soonMs = TELL_SOON_MS;
  const clear = () => { held.tasks.clear(); held.notes.clear(); };
  const after = (ms) => { timer = timers.setTimeout(go, ms); };
  async function go() {
    timer = null;
    if (!on()) { clear(); return; }
    const tasks = [...held.tasks].slice(0, TELL_MAX);
    const notes = [...held.notes].slice(0, TELL_MAX - tasks.length);
    if (!tasks.length && !notes.length) return;
    clear();
    after(TELL_GAP_MS);
    const from = sentNow()?.token;
    let r = null;
    try { r = await send({ tasks, notes, ...(from ? { from } : {}) }); } catch { r = null; }
    if (r?.sent > 0) soonMs = TELL_SOON_MS;
    if (r?.retryAfterMs > 0) {
      for (const id of tasks) held.tasks.add(id);
      for (const id of notes) held.notes.add(id);
      timers.clearTimeout(timer);
      after(Math.min(r.retryAfterMs, 120_000));
    } else if (r?.none && r.soon) {
      timers.clearTimeout(timer);
      after(soonMs);
      soonMs = Math.min(soonMs * 2, TELL_NONE_MS);
    } else if (r?.none) {
      timers.clearTimeout(timer);
      clear();
      timer = timers.setTimeout(() => { timer = null; clear(); }, TELL_NONE_MS);
    }
  }
  return onBus('account-pushed', ({ tasks = [], notes = [] } = {}) => {
    if (!on()) return;
    for (const id of tasks) if (held.tasks.size < TELL_MAX) held.tasks.add(id);
    for (const id of notes) if (held.notes.size < TELL_MAX) held.notes.add(id);
    if (!timer) after(TELL_EVERY_MS);
  });
}

const SENT_KEY = 'echo:push:sent';
const SIGN_OUT_WAIT_MS = 4000;

let server = null;
let account = () => mulloAccount();
let settings = () => getSettings();
let today = () => localDate();
export function usePush(url, { account: acct, settings: read, today: day } = {}) {
  server = url || null;
  if (acct) account = acct;
  if (read) settings = read;
  if (day) today = day;
}

const sentNow = () => disk.get(SENT_KEY, null);

async function remove(acct, token) {
  await acct.server(server, '/api/push/devices/remove', { token });
  disk.remove(SENT_KEY);
}

let running = null;
export function syncPush() {
  running ??= (async () => {
    try {
      if (!server || !pushOnPhone()) return 'none';
      const acct = account();
      const id = acct?.user?.()?.id;
      if (!id) return 'none';
      const info = await pushInfo();
      const token = typeof info?.token === 'string' ? info.token : '';
      const s = settings();
      const before = sentNow();
      if (!s.pushReady) {
        if (!before?.token || before.userId !== id) return 'none';
        await remove(acct, before.token);
        return 'removed';
      }
      if (!token || (info.platform !== 'ios' && info.platform !== 'android')) return 'none';
      const build = Number.parseInt(appBuild(), 10) || 0;
      const want = { userId: id, token, title: s.pushTitle === true, build, day: today() };
      if (before && Object.keys(want).every((k) => before[k] === want[k])) return 'same';
      await acct.server(server, '/api/push/devices', {
        platform: info.platform, token, ...(info.platform === 'ios' ? { env: info.env === 'sandbox' ? 'sandbox' : 'production' } : {}),
        show_title: want.title, app_version: String(APP_VERSION), ...(build ? { native_build: build } : {}),
      });
      disk.set(SENT_KEY, want);
      return 'sent';
    } catch {
      return 'none';
    }
  })().finally(() => { running = null; });
  return running;
}

export async function pushBeforeSignOut(acct = account()) {
  try {
    const before = sentNow();
    if (!server || !before?.token || before.userId !== acct?.user?.()?.id) return;
    await Promise.race([remove(acct, before.token), new Promise((r) => { setTimeout(r, SIGN_OUT_WAIT_MS); })]);
  } catch {  }
}
