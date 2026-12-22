import { db } from '../db.js';
import { disk } from '../disk.js';
import { toServerRow } from '../server-rows.js';
import { QUEUE, AUDIO, AUDIO_GONE } from './keys.js';
import { ORDER, heldBack } from './link.js';
import { queue, settle, chunks, setAside } from './queue.js';
import { Refused, call, json, sendRows, sendDeletes, oneByOne, plainWhy } from './transport.js';
import { underServerClaim, afterServerPass, settledFirst } from './server-claim.js';
import { joinAccountCopies, goneFromAccount } from './adoption.js';

export async function pushRows(step, notify) {
  const snapshot = Object.entries(queue()).filter(([key]) => !heldBack(key, step));
  if (!snapshot.length) return 0;
  const byTable = new Map(ORDER.map((t) => [t, { put: [], delete: [] }]));
  for (const [key, { op, v }] of snapshot) {
    const [table, id] = key.split(':');
    const slot = byTable.get(table);
    if (!slot) { settle(QUEUE, [[key, v]]); continue; }
    (op === 'delete' ? slot.delete : slot.put).push({ key, id, op, v });
  }
  let sent = 0;
  for (const table of ORDER) {
    const items = [];
    for (const it of byTable.get(table).put) {
      let row = await db.get(table, it.id);
      if (!row) { settle(QUEUE, [[it.key, it.v]]); continue; }
      if (table === 'recordings' && underServerClaim(row)) {
        row = await afterServerPass(row);
        if (!row) continue;
      } else if (table === 'recordings') row = await settledFirst(row, it.key);
      if (table === 'recordings' && it.op === 'put' && (await goneFromAccount(row, it.key))) continue;
      items.push({ ...it, row, payload: toServerRow(table, row) });
    }
    for (const chunk of chunks(items)) {
      let done = chunk;
      try {
        await sendRows(table, chunk.map((x) => x.payload));
      } catch (err) {
        if (!(err instanceof Refused)) throw err;
        done = await oneByOne(chunk, (rows) => sendRows(table, rows));
      }
      settle(QUEUE, done.map((x) => [x.key, x.v, x.row]));
      sent += done.length;
      notify();
    }
    if (table === 'recordings') await joinAccountCopies();
  }
  for (const table of [...ORDER].reverse()) {
    for (const chunk of chunks(byTable.get(table).delete, () => 40)) {
      let done = chunk;
      try {
        await sendDeletes(table, chunk.map((x) => x.id));
      } catch (err) {
        if (!(err instanceof Refused)) throw err;
        done = await oneByOne(chunk.map((x) => ({ ...x, payload: x.id })), (ids) => sendDeletes(table, ids));
      }
      settle(QUEUE, done.map((x) => [x.key, x.v]));
      sent += done.length;
    }
  }
  return sent;
}

const baseType = (mime) => String(mime ?? '').split(';')[0].trim() || 'application/octet-stream';

export async function pushAudio(userId, notify) {
  let sent = 0;
  for (const [id, v] of Object.entries(disk.get(AUDIO, {}))) {
    const [file, blob] = await Promise.all([db.get('audio_files', id), db.getBlob(id)]);
    if (!file || !blob) { settle(AUDIO, [[id, v]]); continue; }
    try {
      await call(`storage/v1/object/audio/${userId}/${id}`, {
        method: 'POST', body: blob, headers: { 'Content-Type': baseType(file.mime), 'x-upsert': 'false', 'cache-control': '3600' },
      });
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      if (!/exists|duplicate/i.test(err.message)) {
        setAside(`audio:${id}`, 'upload', plainWhy(err), { detail: err.message });
      }
    }
    settle(AUDIO, [[id, v]]);
    sent += 1;
    notify();
  }
  return sent;
}

export async function dropAccountAudio(userId) {
  const gone = Object.entries(disk.get(AUDIO_GONE, {}));
  for (let i = 0; i < gone.length; i += 100) {
    const part = gone.slice(i, i + 100);
    try {
      await call('storage/v1/object/audio', {
        method: 'DELETE', headers: json, body: JSON.stringify({ prefixes: part.map(([id]) => `${userId}/${id}`) }),
      });
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
    }
    settle(AUDIO_GONE, part);
  }
  return gone.length;
}
