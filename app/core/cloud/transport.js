import { account } from '../account.js';
import { fromServerRow } from '../server-rows.js';
import { setAside } from './queue.js';

export const isForeign = (err) => err?.status === 403 || err?.code === '42501';
export const isDuplicateNote = (table, err) => table === 'recordings' && err?.code === '23505' && /recordings_external/.test(err.message);

export function plainWhy(err) {
  if (err?.status === 413) return 'too big for the account\'s file limit';
  if (err?.status === 401) return 'the sign-in ended';
  if (err?.code === '23503') return 'the note it belongs to isn\'t in the account yet';
  if (err?.code === '23505') return 'the same item is already in the account';
  return 'the account didn\'t accept it';
}

export class Refused extends Error {}

export async function call(path, init) {
  const res = await account().request(path, init);
  if (res.ok) return res;
  const body = await res.json().catch(() => null);
  const message = body?.message ?? body?.error ?? body?.msg ?? `${res.status}`;
  if (res.status >= 500 || res.status === 408 || res.status === 429) {
    const err = new Error(message);
    err.later = true;
    throw err;
  }
  const err = new Refused(message);
  err.status = res.status;
  err.code = body?.code ?? body?.statusCode ?? null;
  throw err;
}

export const json = { 'Content-Type': 'application/json' };

export async function sendRows(table, rows) {
  const prefer = table === 'activity'
    ? 'resolution=ignore-duplicates,return=minimal'
    : 'resolution=merge-duplicates,return=minimal,missing=default';
  await call(`rest/v1/${table}?on_conflict=id`, { method: 'POST', headers: { ...json, Prefer: prefer }, body: JSON.stringify(rows) });
}

export async function sendDeletes(table, ids) {
  await call(`rest/v1/${table}?id=in.(${ids.join(',')})`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
}

export async function oneByOne(items, send) {
  const done = [];
  for (const item of items) {
    try {
      await send([item.payload]);
      done.push(item);
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      const duplicate = isDuplicateNote(item.key.split(':')[0], err);
      setAside(item.key, item.op, duplicate ? 'already in your account' : plainWhy(err), { foreign: isForeign(err), duplicate, detail: err.message });
      done.push(item);
    }
  }
  return done;
}

export async function accountRows(table, filter) {
  const q = new URLSearchParams({ select: '*', ...filter });
  return (await (await call(`rest/v1/${table}?${q}`, { method: 'GET' })).json()).map((r) => fromServerRow(table, r));
}
