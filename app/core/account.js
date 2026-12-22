import { disk } from './disk.js';
import { emit } from './bus.js';

const SESSION_KEY = 'echo:session';
const MULLO_SESSION_KEY = 'echo:session:mullo';
const PRO_LINK = 'echo:pro-link';
const REFRESH_EARLY_S = 60;
const REDIRECT_KEY = 'echo:signin:redirect';
const REDIRECT_TTL_MS = 10 * 60_000;
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function redirectPending() {
  return disk.get(REDIRECT_KEY, null);
}

function sessionStore(diskKey, [save, load, clear]) {
  const nativeBox = () => {
    const n = globalThis.MulloNative;
    return typeof n?.[save] === 'function' ? n : null;
  };
  return {
    load() {
      const n = nativeBox();
      if (n) {
        const raw = n[load]();
        if (!raw) return null;
        try { return JSON.parse(raw); } catch { return null; }
      }
      return disk.get(diskKey, null);
    },
    save(session) {
      const n = nativeBox();
      if (n) n[save](JSON.stringify(session)); else disk.set(diskKey, session);
    },
    clear() {
      const n = nativeBox();
      if (n) n[clear](); else disk.remove(diskKey);
    },
  };
}

export const deviceSessionStore = sessionStore(SESSION_KEY, ['saveSession', 'loadSession', 'clearSession']);
export const mulloSessionStore = sessionStore(MULLO_SESSION_KEY, ['saveMulloSession', 'loadMulloSession', 'clearMulloSession']);

export async function signInNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  const raw = hex(bytes);
  return { raw, hashed: hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))) };
}

export const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const CODE_SHAPE = /^\d{6,10}$/;
const REVIEW_PASSWORD_SHAPE = /(?!)/;

function problem(status, body) {
  const msg = String(body?.msg ?? body?.error_description ?? body?.message ?? '');
  if (status === 429 || /only request this after/i.test(msg)) {
    const s = /after (\d+) seconds?/i.exec(msg)?.[1];
    return s ? `Wait ${s} seconds, then ask for a new code.` : 'Too many tries. Wait a minute and try again.';
  }
  if (/expired or is invalid|otp_expired|invalid.*token/i.test(msg + (body?.error_code ?? ''))) {
    return 'That code is wrong or has expired. Check the newest email, or ask for a new code.';
  }
  if (/sending.*email/i.test(msg)) return 'The email could not be sent. Try again in a minute.';
  if (/signups? not allowed/i.test(msg)) return 'New accounts are closed on this server.';
  return msg || `The sign-in server answered ${status}.`;
}

const OFFLINE = 'No connection. Try again when you have signal.';

function firstName(meta) {
  const name = String(meta?.given_name ?? meta?.full_name ?? meta?.name ?? '').trim().split(/\s+/)[0];
  return name || null;
}

function toSession(body, now) {
  if (!body?.access_token || !body?.refresh_token || !body?.user?.id) throw new Error('The sign-in server sent back something unexpected.');
  const name = firstName(body.user.user_metadata);
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    expires_at: Number(body.expires_at) || Math.floor(now() / 1000) + Number(body.expires_in || 3600),
    user: { id: body.user.id, email: body.user.email ?? null, ...(name ? { name } : {}) },
  };
}

export function createAccount({ url, key, fetch = globalThis.fetch, store = deviceSessionStore, now = Date.now, event = 'account', refreshWaitMs = 15_000 } = {}) {
  const on = Boolean(url && key);
  let session = on ? store.load() : null;
  let refreshing = null;

  async function call(path, body, { token } = {}) {
    let res;
    try {
      res = await fetch(`${url}/auth/v1/${path}`, {
        method: 'POST',
        headers: { apikey: key, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body ?? {}),
      });
    } catch {
      const err = new Error(OFFLINE);
      err.offline = true;
      throw err;
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error(problem(res.status, data));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function keep(next) {
    session = next;
    if (next) store.save(next); else store.clear();
    emit(event, user());
  }

  function user() {
    return session ? { ...session.user } : null;
  }

  function newerStored() {
    const stored = store.load();
    const fresh = stored?.refresh_token && stored.refresh_token !== session?.refresh_token
      && stored.expires_at > now() / 1000 && stored.user?.id === session?.user?.id;
    if (!fresh) return false;
    session = stored;
    emit(event, user());
    return true;
  }

  async function refresh() {
    if (!refreshing) {
      refreshing = (async () => {
        if (newerStored()) return;
        const held = session;
        try {
          keep(toSession(await call('token?grant_type=refresh_token', { refresh_token: held.refresh_token }), now));
        } catch (err) {
          if (err.offline || !err.status || err.status >= 500) return;
          if (newerStored()) return;
          if (session === held) keep(null);
        }
      })().finally(() => { refreshing = null; });
    }
    await refreshing;
  }
  async function refreshAtMost(ms) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, ms); });
    try { await Promise.race([refresh(), late]); } finally { clearTimeout(timer); }
  }

  return {
    on,
    user,

    async sendCode(email) {
      const clean = String(email ?? '').trim().toLowerCase();
      if (!EMAIL_SHAPE.test(clean)) throw new Error('That doesn\'t look like an email address.');
      await call('otp', { email: clean, create_user: true });
      return clean;
    },

    async verifyCode(email, code) {
      const token = String(code ?? '').replace(/\s+/g, '');
      if (REVIEW_PASSWORD_SHAPE.test(token)) {
        keep(toSession(await call('token?grant_type=password', { email, password: token }), now));
        return user();
      }
      if (!CODE_SHAPE.test(token)) throw new Error('The code is the digits in the email.');
      keep(toSession(await call('verify', { type: 'email', email, token }), now));
      return user();
    },

    async signInWithIdToken(provider, idToken, nonce) {
      keep(toSession(await call('token?grant_type=id_token', { provider, id_token: idToken, nonce }), now));
      return user();
    },

    async redirectUrl(provider, returnTo, extra = {}) {
      const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
      const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      disk.set(REDIRECT_KEY, { ...extra, provider, url, verifier, at: now() });
      const q = new URLSearchParams({ provider, redirect_to: returnTo, code_challenge: challenge, code_challenge_method: 's256' });
      return `${url}/auth/v1/authorize?${q}`;
    },

    async finishRedirect(code) {
      const pending = disk.get(REDIRECT_KEY, null);
      disk.remove(REDIRECT_KEY);
      if (!pending?.verifier || pending.url !== url || now() - pending.at > REDIRECT_TTL_MS) {
        throw new Error('That sign-in took too long or was started elsewhere. Try again.');
      }
      keep(toSession(await call('token?grant_type=pkce', { auth_code: String(code), code_verifier: pending.verifier }), now));
      return user();
    },

    async providers() {
      try {
        const res = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } });
        const external = res.ok ? (await res.json())?.external ?? {} : {};
        return { google: external.google === true, apple: external.apple === true };
      } catch {
        return { google: false, apple: false };
      }
    },

    async accessToken() {
      if (!session) return null;
      if (session.expires_at - REFRESH_EARLY_S <= now() / 1000) await refreshAtMost(refreshWaitMs);
      if (!session || session.expires_at <= now() / 1000) return null;
      return session.access_token;
    },

    async request(path, { method = 'GET', headers = {}, body } = {}) {
      const send = async (token) => {
        try {
          return await fetch(`${url}/${path}`, { method, body, headers: { apikey: key, ...headers, Authorization: `Bearer ${token}` } });
        } catch {
          const err = new Error(OFFLINE);
          err.offline = true;
          throw err;
        }
      };
      const noSession = () => {
        const err = new Error(session ? OFFLINE : 'Signed out.');
        if (session) err.offline = true; else err.signedOut = true;
        return err;
      };
      let token = await this.accessToken();
      if (!token) throw noSession();
      let res = await send(token);
      if (res.status === 401) {
        await refresh();
        token = session && session.expires_at > now() / 1000 ? session.access_token : null;
        if (!token) throw noSession();
        res = await send(token);
      }
      return res;
    },

    async linkPro(workerUrl, proKey) {
      const token = await this.accessToken();
      if (!token || !proKey) return false;
      let res;
      try {
        res = await fetch(`${workerUrl}/api/link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ key: proKey }),
        });
      } catch {
        const err = new Error(OFFLINE);
        err.offline = true;
        throw err;
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Mullo Pro answered ${res.status}`);
      disk.set(PRO_LINK, session?.user.id ?? null);
      return true;
    },

    async server(workerUrl, path, body) {
      const token = await this.accessToken();
      if (!token) throw Object.assign(new Error(session ? OFFLINE : 'Sign in first.'), { offline: Boolean(session) });
      const form = typeof FormData !== 'undefined' && body instanceof FormData;
      let res;
      try {
        res = await fetch(`${workerUrl}${path}`, body === undefined
          ? { headers: { Authorization: `Bearer ${token}` } }
          : form
            ? { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body }
            : { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      } catch {
        throw Object.assign(new Error(OFFLINE), { offline: true });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data.error ?? `Mullo's server answered ${res.status}`), { status: res.status, code: data.code ?? null });
      return data;
    },

    async schemaVersion() {
      try {
        const res = await fetch(`${url}/rest/v1/rpc/schema_version`, { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: '{}' });
        if (res.status === 404) return 0;
        if (!res.ok) return null;
        const v = Number(await res.json());
        return Number.isInteger(v) ? v : null;
      } catch { return null; }
    },

    async approve(authorizationId) {
      const path = `auth/v1/oauth/authorizations/${encodeURIComponent(authorizationId)}`;
      const read = async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.msg ?? data.message ?? data.error_description ?? `The account server answered ${res.status}`);
        return data;
      };
      const details = await read(await this.request(path));
      if (details.redirect_url && !details.authorization_id) return details.redirect_url;
      const done = await read(await this.request(`${path}/consent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'approve' }),
      }));
      return done.redirect_url;
    },

    async endAllAccess(workerUrl, { keepThisDevice = false } = {}) {
      if (!session) return { signedIn: false };
      if (workerUrl) {
        let keys = [];
        try { ({ keys = [] } = await this.server(workerUrl, '/api/keys')); } catch (err) { if (err.status !== 503) throw err; }
        for (const k of keys) await this.server(workerUrl, '/api/keys/revoke', { id: k.id });
      }
      const res = await this.request('auth/v1/user/oauth/grants');
      if (res.ok) {
        const list = await res.json().catch(() => []);
        for (const g of Array.isArray(list) ? list : []) {
          const out = await this.request(`auth/v1/user/oauth/grants?client_id=${encodeURIComponent(g.client?.id ?? g.client_id)}`, { method: 'DELETE' });
          if (!out.ok) throw new Error(`The account server answered ${out.status} while disconnecting an app.`);
        }
      } else if (res.status !== 404) throw new Error(`The account server answered ${res.status}.`);
      await call(`logout?scope=${keepThisDevice ? 'others' : 'global'}`, {}, { token: await this.accessToken() });
      if (!keepThisDevice) keep(null);
      return { signedIn: true };
    },

    async removeAllAudio(me) {
      const asJson = { 'Content-Type': 'application/json' };
      for (let round = 0; round < 200; round++) {
        const listed = await this.request('storage/v1/object/list/audio', { method: 'POST', headers: asJson, body: JSON.stringify({ prefix: me, limit: 100, offset: 0 }) });
        if (!listed.ok) throw new Error(`The account server answered ${listed.status} while listing your audio.`);
        const files = (await listed.json().catch(() => [])).filter((o) => o?.id && o.name);
        if (!files.length) break;
        const gone = await this.request('storage/v1/object/audio', { method: 'DELETE', headers: asJson, body: JSON.stringify({ prefixes: files.map((o) => `${me}/${o.name}`) }) });
        if (!gone.ok) throw new Error(`The account server answered ${gone.status} while deleting your audio.`);
      }
    },

    isReviewAccount() {
      try {
        const claims = JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        return claims?.app_metadata?.review_account === true;
      } catch {
        return false;
      }
    },

    async resetReview(workerUrl) {
      const me = session?.user.id;
      if (!me || !this.isReviewAccount()) return false;
      if (((await this.schemaVersion()) ?? 0) < 7) return false;
      if (workerUrl) await this.server(workerUrl, '/api/review/reset', {});
      await this.removeAllAudio(me);
      const res = await this.request('rest/v1/rpc/reset_review_account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message ?? `The account server answered ${res.status}.`);
      }
      return true;
    },

    signInMethods() {
      try {
        const claims = JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        const methods = claims?.app_metadata?.providers ?? [claims?.app_metadata?.provider];
        return methods.filter((m) => typeof m === 'string');
      } catch {
        return [];
      }
    },

    async deleteAccount(workerUrl, { appleCode = null } = {}) {
      const me = session?.user.id;
      if (!me) throw new Error('Sign in first.');
      const step = await this.schemaVersion();
      if (step === null) throw Object.assign(new Error(OFFLINE), { offline: true });
      if (step < 5) throw new Error('This server can\'t delete accounts yet: it needs setup step 5 (Settings, Developers, Your own server).');
      if (workerUrl) await this.server(workerUrl, '/api/account/delete', appleCode ? { apple_code: appleCode } : {});
      const asJson = { 'Content-Type': 'application/json' };
      await this.removeAllAudio(me);
      const res = await this.request('rest/v1/rpc/delete_my_account', { method: 'POST', headers: asJson, body: '{}' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message ?? `The account server answered ${res.status}.`);
      }
      disk.remove(PRO_LINK);
      keep(null);
    },

    proLinked() {
      return Boolean(session && disk.get(PRO_LINK, null) === session.user.id);
    },

    async signOut() {
      const token = session?.access_token;
      keep(null);
      if (token) await call('logout?scope=local', {}, { token }).catch(() => {});
    },
  };
}

let current = createAccount({});
export function useAccount(account) { current = account; }
export const account = () => current;

let mulloCurrent = null;
export function useMulloAccount(acct) { mulloCurrent = acct; }
export const mulloAccount = () => mulloCurrent ?? current;
export const twoAccounts = () => Boolean(mulloCurrent && mulloCurrent !== current);
