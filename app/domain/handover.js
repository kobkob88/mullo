import { db } from '../core/db.js';
import { disk } from '../core/disk.js';

export const HANDOVER_HASH = '#/handover';
const KEY_PREFIX = 'echo:';
const CHUNK_CHARS = 512 * 1024;
const AUDIO_CHUNK_BYTES = 384 * 1024;

const native = () => globalThis.MulloNative ?? null;
export const canExport = (n = native()) => ['handoverBegin', 'handoverPut', 'handoverSeal'].every((f) => typeof n?.[f] === 'function');
export const importPending = (n = native()) => typeof n?.handoverPending === 'function' && n.handoverPending() === true;

function pieces(lines, size = CHUNK_CHARS) {
  const out = [];
  let cur = '';
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > size) { out.push(cur); cur = ''; }
    cur += `${line}\n`;
  }
  if (cur) out.push(cur);
  return out;
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function exportLibrary(n = native()) {
  if (!canExport(n)) throw new Error('No handover on this device.');
  n.handoverBegin();
  const rows = await db.dumpAll();
  const tables = {};
  for (const [table, list] of Object.entries(rows)) {
    tables[table] = list.length;
    for (const piece of pieces(list.map((r) => JSON.stringify(r)))) n.handoverPut('rows', table, piece);
  }
  const keys = disk.dump(KEY_PREFIX);
  for (const piece of pieces(keys.map((e) => JSON.stringify(e)))) n.handoverPut('keys', '', piece);
  const audio = [];
  for (const { id } of await db.listBlobs()) {
    const blob = await db.getBlob(id);
    if (!blob) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const parts = Math.max(1, Math.ceil(bytes.length / AUDIO_CHUNK_BYTES));
    for (let p = 0; p < parts; p += 1) {
      n.handoverPut('audio', id, toBase64(bytes.subarray(p * AUDIO_CHUNK_BYTES, (p + 1) * AUDIO_CHUNK_BYTES)));
    }
    audio.push({ id, bytes: bytes.length, type: blob.type || '' });
  }
  const manifest = { v: 1, at: new Date().toISOString(), tables, keys: keys.length, audio };
  n.handoverSeal(JSON.stringify(manifest));
  return manifest;
}

const lines = (text) => text.split('\n').filter(Boolean).map((l) => JSON.parse(l));

async function read(fetchFn, path) {
  const res = await fetchFn(path);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res;
}

export async function importLibrary({ n = native(), fetch: fetchFn = globalThis.fetch } = {}) {
  const manifest = JSON.parse(n.handoverManifest());
  const missing = [];
  for (const [table, want] of Object.entries(manifest.tables)) {
    const rows = want ? lines(await (await read(fetchFn, `/handover/rows/${table}`)).text()) : [];
    let got = 0;
    for (const row of rows) {
      await db.restoreDump(table, row);
      if (await db.get(table, row.id)) got += 1;
    }
    if (rows.length !== want || got !== want) missing.push({ kind: 'rows', table, want, got });
  }
  const keys = manifest.keys ? lines(await (await read(fetchFn, '/handover/keys')).text()) : [];
  disk.restore(keys);
  if (keys.length !== manifest.keys) missing.push({ kind: 'keys', want: manifest.keys, got: keys.length });
  let audioGot = 0;
  for (const f of manifest.audio) {
    const bytes = await (await read(fetchFn, `/handover/audio/${f.id}`)).arrayBuffer();
    if (bytes.byteLength !== f.bytes) continue;
    await db.restoreBlob(f.id, new Blob([bytes], { type: f.type }));
    if ((await db.getBlob(f.id))?.size === f.bytes) audioGot += 1;
  }
  if (audioGot !== manifest.audio.length) missing.push({ kind: 'audio', want: manifest.audio.length, got: audioGot });
  if (!missing.length) n.handoverDone();
  return { ok: !missing.length, missing };
}
