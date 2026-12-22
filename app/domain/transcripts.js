import { db } from '../core/db.js';
import { newId } from '../core/ids.js';
import { cleanSegments, transcriptRow } from './note-rows.js';

export { cleanSegments };

export async function transcriptFor(recordingId) {
  const rows = await db.list('transcripts', (t) => t.recording_id === recordingId);
  return rows[0] ?? null;
}

export async function listTranscripts() {
  return db.list('transcripts');
}

export function segmentsFromText(text) {
  return cleanSegments(String(text ?? '').split(/\n+/).map((line) => {
    const m = /^\s*([^:]{1,30}):\s+(.+)$/.exec(line);
    return m ? { speaker: m[1], text: m[2] } : { text: line };
  }));
}

export async function saveTranscript(recordingId, segments, { language = null, origin = 'device', reason, batch, expected } = {}) {
  const existing = await transcriptFor(recordingId);
  return db.put('transcripts', transcriptRow(recordingId, segments, { id: existing?.id ?? newId(), language, origin }),
    { expected: expected ?? existing?.updated_at, reason, batch });
}

export function cutSegments(segments, index, side, earlier = null) {
  const list = segments ?? [];
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return null;
  const end = side === 'end';
  if (end ? index >= list.length - 1 : index <= 0) return null;
  const kept = end ? list.slice(0, index + 1) : list.slice(index);
  const at = end ? list[index + 1].start_ms : list[index].start_ms;
  const cut = { ...(earlier ?? {}) };
  if (Number.isFinite(at)) cut[end ? 'to_ms' : 'from_ms'] = at;
  return { kept, removed: list.length - kept.length, cut: Object.keys(cut).length ? cut : null };
}

export function applyCut(segments, cut) {
  const list = segments ?? [];
  if (!cut || (cut.from_ms == null && cut.to_ms == null)) return list;
  if (!list.every((s) => Number.isFinite(s.start_ms))) return list;
  const kept = list.filter((s) => (cut.from_ms == null || s.start_ms >= cut.from_ms) && (cut.to_ms == null || s.start_ms < cut.to_ms));
  return kept.length ? kept : list;
}

export async function saveCutTranscript(existing, segments, cut, { reason, batch }) {
  return db.put('transcripts', { id: existing.id, segments: cleanSegments(segments), cut }, { expected: existing.updated_at, reason, batch });
}

export async function deleteTranscriptFor(recordingId, { intent, batch, reason }) {
  const t = await transcriptFor(recordingId);
  if (!t) return null;
  return db.remove('transcripts', t.id, { intent, expected: t.updated_at, batch, reason });
}
