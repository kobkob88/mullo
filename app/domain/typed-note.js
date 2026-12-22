import { createRecording, getRecording, deleteRecording } from './recordings.js';
import { saveTranscript, segmentsFromText } from './transcripts.js';
import { summariseInBackground, isRunning, stopWork } from './jobs.js';
import { transcriptOnlyOn } from './pipeline.js';
import { undoProposal, learnFact } from './effects.js';
import { getSettings } from '../core/settings.js';
import { timeOfDay } from '../core/dates.js';

export async function saveTypedNote(text, { from = 'record', tag = null } = {}) {
  const segments = segmentsFromText(text);
  if (!segments.length) return { ok: false, error: 'Type something first' };
  const s = getSettings();
  const rec = await createRecording({
    title: `Note · ${timeOfDay(new Date().toISOString())}`,
    source: 'device', language: s.listen, template: s.template,
    ...(transcriptOnlyOn() ? { transcript_only: true } : {}),
    ...(tag ? { folder_id: tag } : {}),
  });
  if (!rec?.id) return { ok: false, error: 'Could not save the note - try again.' };
  await saveTranscript(rec.id, segments, { language: s.listen, origin: 'typed', reason: from === 'ask' ? 'saved from Ask' : undefined });
  summariseInBackground(rec.id, { template: s.template });
  return { ok: true, rec };
}

export async function undoTypedNote(id) {
  if (isRunning(id)) await (await stopWork(id)).cancelling;
  let rec = await getRecording(id);
  if (!rec) return { ok: true, kept: 0 };
  let kept = 0;
  for (const p of rec.effects?.proposals ?? []) {
    if (!p.undo) continue;
    const res = await undoProposal(id, p.id);
    if (res.ok) kept += res.kept ?? 0;
  }
  for (const x of rec.effects?.learned ?? []) {
    if (x.state === 'added') await learnFact(id, x.id, 'undo').catch(() => null);
  }
  rec = await getRecording(id);
  if (!rec) return { ok: true, kept };
  const res = await deleteRecording(rec, { reason: 'undone from Ask' });
  return res?.ok ? { ok: true, kept } : { ok: false, error: 'The note changed meanwhile - try again.' };
}
