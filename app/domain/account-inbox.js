import { mulloAccount } from '../core/account.js';
import { linkState } from '../core/cloud-sync.js';

const EVERY_MS = 60_000;
let server = null;
let account = () => mulloAccount();
let linked = () => linkState();
export function useAccountInbox(url, { signedIn, link } = {}) {
  server = url || null;
  if (signedIn) account = signedIn;
  if (link) linked = link;
  last = 0;
}

let last = 0;
let running = null;

export function collectAccountInbox(deps, { force = false } = {}) {
  if (!server) return Promise.resolve(0);
  if (!force && Date.now() - last < EVERY_MS) return Promise.resolve(0);
  running ??= collect(deps).catch(() => 0).finally(() => { running = null; });
  return running;
}

async function collect({ findExisting, save }) {
  const acct = account();
  if (!acct?.user?.()) return 0;
  if (linked() !== 'mine') return 0;
  last = Date.now();
  let notes;
  try {
    ({ notes = [] } = await acct.server(server, '/api/inbox'));
  } catch {
    return 0;
  }
  let saved = 0;
  const gotIt = [];
  for (const note of Array.isArray(notes) ? notes : []) {
    if (typeof note?.id !== 'string' || note.ai?.state !== 'done') continue;
    try {
      const existing = await findExisting(note.id, note);
      if (existing?.wait) continue;
      if (!existing) {
        await save(note);
        saved += 1;
      }
      gotIt.push(note.id);
    } catch {
    }
  }
  if (gotIt.length) await acct.server(server, '/api/inbox/done', { ids: gotIt }).catch(() => {});
  return saved;
}
