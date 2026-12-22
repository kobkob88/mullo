import { mulloAccount } from '../core/account.js';
import { disk } from '../core/disk.js';

export const SWITCHES = ['own_key', 'own_server', 'on_phone', 'transcript_only'];
const SENT_KEY = 'echo:switches:sent';

let server = null;
let read = async () => ({});
let account = () => mulloAccount();
export function useSwitches(url, { read: reader, signedIn } = {}) {
  server = url || null;
  if (reader) read = reader;
  if (signedIn) account = signedIn;
}

export function changesOf(now, before) {
  const set = {};
  const seen = {};
  for (const name of SWITCHES) {
    if (typeof now?.[name] !== 'boolean') continue;
    if (typeof before?.[name] !== 'boolean') seen[name] = now[name];
    else if (before[name] !== now[name]) set[name] = now[name];
  }
  const out = {
    ...(Object.keys(set).length ? { set } : {}),
    ...(Object.keys(seen).length ? { seen } : {}),
  };
  return Object.keys(out).length ? out : null;
}

let running = null;
export function checkSwitches() {
  running ??= (async () => {
    try {
      if (!server) return false;
      const id = account()?.user?.()?.id;
      if (!id) return false;
      const now = await read();
      const all = disk.get(SENT_KEY, {});
      const body = changesOf(now, all[id] ?? {});
      if (!body) return false;
      try {
        await account().server(server, '/api/switches', body);
      } catch {
        return false;
      }
      const after = disk.get(SENT_KEY, {});
      after[id] = { ...(after[id] ?? {}), ...(body.seen ?? {}), ...(body.set ?? {}) };
      disk.set(SENT_KEY, after);
      return true;
    } catch {
      return false;
    }
  })().finally(() => { running = null; });
  return running;
}

let timer = null;
export function switchesSoon(ms = 1500) {
  clearTimeout(timer);
  timer = setTimeout(() => { checkSwitches(); }, ms);
}
