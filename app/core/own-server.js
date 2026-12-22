import { disk } from './disk.js';
import { inAndroidApp } from './native.js';

const KEY = 'echo:own-server';
const SUPABASE_HOST = /^[a-z0-9-]{3,63}\.supabase\.co$/;

function jwtRole(key) {
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (parts[1].length % 4)) % 4));
    return JSON.parse(json)?.role ?? null;
  } catch { return null; }
}

export function checkServer(rawUrl, rawKey, { browser = !inAndroidApp() } = {}) {
  let u;
  try { u = new URL(String(rawUrl ?? '').trim()); } catch { return { problem: 'The project address starts with https://' }; }
  if (u.protocol !== 'https:' || !u.hostname) return { problem: 'The project address starts with https://' };
  const key = String(rawKey ?? '').trim();
  if (key.startsWith('sb_secret_')) return { problem: 'That\'s a secret key. Use the publishable key: a secret key must never be in a browser.' };
  const role = jwtRole(key);
  if (role === 'service_role') return { problem: 'That\'s the service key. Use the anon or publishable key: the service key must never be in a browser.' };
  if (!/^sb_publishable_[A-Za-z0-9_-]{10,200}$/.test(key) && role !== 'anon') return { problem: 'That doesn\'t look like a publishable key (sb_publishable_...).' };
  if (browser && !SUPABASE_HOST.test(u.hostname)) {
    return { problem: 'In a browser, Mullo can use a project hosted on supabase.co (https://<project>.supabase.co). A self-hosted server works in the Android app.' };
  }
  return { url: u.origin, key };
}

export function browserServer() {
  if (inAndroidApp()) return null;
  const saved = disk.get(KEY, null);
  if (!saved) return null;
  const clean = checkServer(saved.url, saved.key, { browser: true });
  return clean.problem ? null : clean;
}

export function keepBrowserServer({ url, key }) {
  disk.set(KEY, { url, key });
}

export function dropBrowserServer() {
  disk.remove(KEY);
}

export function withBrowserServer(config) {
  const own = browserServer();
  return own ? {
    ...config, supabaseUrl: own.url, supabaseAnonKey: own.key, ownServer: true,
    mulloSupabaseUrl: config.supabaseUrl, mulloSupabaseAnonKey: config.supabaseAnonKey,
  } : config;
}
