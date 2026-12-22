import { account } from './account.js';

export function mulloServerOf(config) {
  const plan = config?.aiPlan;
  const url = config?.bridgeUrl;
  if ((plan !== 'account' && plan !== 'pro') || typeof url !== 'string') return null;
  return url ? url.replace(/\/+$/, '') : location.origin;
}

const API_KEYS_CLIENT = 'Mullo API keys';

export async function connectedApps(acct = account()) {
  try {
    const res = await acct.request('auth/v1/user/oauth/grants');
    if (res.status === 404) return { off: true };
    if (!res.ok) return { problem: `The account server answered ${res.status}.` };
    const list = await res.json();
    return { list: (Array.isArray(list) ? list : []).map((g) => {
      const raw = g.client?.name ?? g.client_name ?? null;
      return {
        id: g.client?.id ?? g.client_id,
        raw,
        name: raw === API_KEYS_CLIENT ? 'Your API keys (all of them)' : (raw ?? 'An app'),
        at: g.granted_at ?? g.created_at ?? null,
      };
    }).filter((g) => g.id) };
  } catch (err) {
    if (err.offline) throw err;
    return { problem: err.message };
  }
}

export const CLAUDE_CLIENT = /claude/i;
export const isClaude = (app) => CLAUDE_CLIENT.test(app?.raw ?? app?.name ?? '');

const FRESH_MS = 60_000;
let known = null;
let asking = null;

export function claudeConnected({ then } = {}) {
  const user = account().user()?.id ?? null;
  if (!user) return null;
  const mine = known?.user === user ? known : null;
  if (!mine || Date.now() - mine.at > FRESH_MS) {
    checkClaude().then((value) => { if (value !== (mine?.value ?? null)) then?.(value); }, () => {});
  }
  return mine ? mine.value : null;
}

export async function checkClaude() {
  const user = account().user()?.id ?? null;
  if (!user) return null;
  if (asking?.user === user) return asking.promise;
  const promise = (async () => {
    try {
      const apps = await connectedApps();
      if (!apps.list) return known?.user === user ? known.value : null;
      const value = apps.list.some(isClaude);
      known = { user, at: Date.now(), value };
      return value;
    } catch {
      return known?.user === user ? known.value : null;
    } finally {
      asking = null;
    }
  })();
  asking = { user, promise };
  return promise;
}

export function forgetConnectedApps() { known = null; }
