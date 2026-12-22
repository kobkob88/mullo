import { createRecording, updateRecording, getRecording, findByExternal } from './recordings.js';
import { saveTranscript, transcriptFor } from './transcripts.js';
import { actionsFor, replaceExtracted } from './actions.js';
import { newId } from '../core/ids.js';
import { deletedNote } from '../core/audit.js';
import { accountNote, deletedInAccount } from '../core/cloud-sync.js';
import { canTranscribe, applyPrepared, partialOf, transcriptOnlyOn } from './pipeline.js';
import { transcribeAndSummarise, summariseInBackground, thisDevice } from './jobs.js';
import { saveAudio } from '../core/files.js';
import { missingTail } from '../core/coverage.js';
import { OWN_KEY_RETRY_CODE } from '../core/own-ai.js';
import { cleanPauses } from '../core/pauses.js';
import { rememberSpeech } from './uploads.js';
import { takeStopUpload } from './stop-upload.js';
import { formatForLength } from './templates.js';

export async function saveCapturedAudio({
  blob, durationMs, segments = [], language, template, title,
  source = 'device', externalId = null, recordedAt = null, prepared = null, watchBattery = null, pauses = null,
  id = null, stopUpload = null, threadParent = null, threadClaude = false,
}) {
  template = formatForLength(template, durationMs);
  const paused = cleanPauses(pauses);
  const ready = prepared?.state === 'done' && prepared.transcript?.segments?.length && prepared.processed;
  const silent = prepared?.state === 'silent';
  const sent = prepared?.state === 'sent' && typeof prepared.job?.id === 'string' ? prepared.job : null;
  const only = !ready && transcriptOnlyOn();
  const ai = canTranscribe();
  const atStop = stopUpload?.mark?.upload ? stopUpload : null;
  const rec = await createRecording({
    ...(id ? { id } : {}),
    ...(atStop ? { transcribe_job: { ...atStop.mark, at: new Date().toISOString() }, ...(atStop.check ? { audio_check: atStop.check } : {}) } : {}),
    title, source, external_id: externalId, recorded_at: recordedAt ?? undefined, watch_battery: watchBattery,
    ...(paused.length ? { pauses: paused } : {}),
    ...(typeof threadParent === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(threadParent) && threadParent !== externalId
      ? { thread_parent: threadParent, ...(threadClaude === true ? { thread_claude: true } : {}) } : {}),
    ...(only ? { transcript_only: true } : {}),
    duration_ms: durationMs, language, template: ready ? formatForLength(prepared.template_id ?? template, durationMs) : template,
    status: ready ? 'processing' : ai || only ? 'transcribing' : 'processing',
    work_device: thisDevice(),
  });
  if (atStop?.speech) rememberSpeech(rec.id, atStop.speech);
  if (sent) {
    const payer = sent.own === false ? { by: 'plan' } : sent.own === true ? { own: true } : {};
    await updateRecording(rec.id, {
      transcribe_job: { id: sent.id, language: sent.language ?? null, target: sent.target ?? null, ...payer, at: new Date().toISOString() },
    });
  }
  let audioError = null;
  if (blob) {
    try {
      const file = await saveAudio(blob, { recordingId: rec.id, durationMs });
      await updateRecording(rec.id, { audio_file_id: file.id });
    } catch (err) {
      audioError = err;
    }
  }
  if (ready) {
    await saveTranscript(rec.id, prepared.transcript.segments, {
      language: prepared.transcript.language ?? language, origin: prepared.transcript.engine ?? 'ai',
      reason: 'made ready in the background',
    });
    if (prepared.check) await updateRecording(rec.id, { audio_check: prepared.check });
    const tail = prepared.transcript.partial ?? missingTail(prepared.transcript.segments, durationMs);
    if (partialOf(tail)) await updateRecording(rec.id, { transcript_partial: partialOf(tail) });
    await applyPrepared(rec.id, prepared.processed);
    return { rec, ai: true, audioError, prepared: true };
  }
  if (prepared?.state === 'failed' && prepared.code === OWN_KEY_RETRY_CODE) {
    await saveTranscript(rec.id, segments, { language, origin: 'device-live' });
    await updateRecording(rec.id, {
      status: 'needs_transcript',
      transcribe_error: { message: String(prepared.error ?? 'The transcription failed'), offline: false, pending: false, code: OWN_KEY_RETRY_CODE, at: new Date().toISOString() },
    }, { reason: 'own key: the background transcription failed, not tried again' });
    return { rec, ai: false, audioError, prepared: true };
  }
  if (silent) {
    await saveTranscript(rec.id, [], { language, origin: 'device-live' });
    await updateRecording(rec.id, {
      status: 'needs_transcript', no_speech: true, title: 'No speech heard', audio_check: prepared.check ?? null,
    }, { reason: 'no speech heard - not sent to the AI' });
    return { rec, ai: false, audioError, prepared: true };
  }
  await saveTranscript(rec.id, segments, { language, origin: 'device-live' });
  if (ai || only) transcribeAndSummarise(rec.id, { language });
  else {
    await updateRecording(rec.id, { ai_waiting: true });
    summariseInBackground(rec.id, { template });
  }
  return { rec, ai, audioError };
}

export const needsAudio = (rec) => Boolean(rec) && !rec.audio_file_id;

const fromPhone = (entry) => entry?.from === 'phone';
export async function findInboxEntry(entry) {
  if (!fromPhone(entry)) return findByExternal('watch', entry.id);
  return (await getRecording(entry.id)) ?? findByExternal('device', entry.id);
}
export function inboxEntryFields(entry, { language = null } = {}) {
  if (!fromPhone(entry)) {
    const stopUpload = entry?.upload ? takeStopUpload(entry.upload, { language }) : null;
    return stopUpload ? { stopUpload } : {};
  }
  return { id: entry.id, stopUpload: takeStopUpload(entry.upload ?? null, { language }) };
}
export const inAccountEntry = (entry) => ['saved', 'there'].includes(entry?.ai?.account?.state);
export async function existingWatchNote(entry, { adopted = null } = {}) {
  const here = await findInboxEntry(entry);
  if (fromPhone(entry)) return here;
  if (here) {
    await completeWatchNote(here, entry.ai);
    return here;
  }
  const there = await accountNote('watch', entry.id);
  if (there) {
    await completeWatchNote(there, entry.ai);
    adopted?.(await getRecording(there.id));
    return there;
  }
  if (await deletedNote(entry.id)) return { id: entry.id, deleted: true };
  if ((await deletedInAccount('watch', entry.id)) === true) return { id: entry.id, deleted: true };
  if (inAccountEntry(entry)) return { id: entry.id, wait: true };
  return null;
}

export async function completeWatchNote(rec, prepared) {
  const ready = prepared?.state === 'done' && prepared.transcript?.segments?.length && prepared.processed;
  if (!rec || !ready) return false;
  if ((await transcriptFor(rec.id))?.segments?.length) return false;
  const saved = await saveTranscript(rec.id, prepared.transcript.segments, {
    language: prepared.transcript.language ?? rec.language ?? null, origin: prepared.transcript.engine ?? 'ai',
    reason: 'made ready in the background',
  });
  if (saved?.ok === false) throw new Error(saved.error ?? 'The transcript could not be saved.');
  const now = await getRecording(rec.id);
  if (!now.summary) await applyPrepared(rec.id, prepared.processed);
  else if (!(await actionsFor(rec.id)).length) {
    await replaceExtracted(rec.id, Array.isArray(prepared.processed.actions) ? prepared.processed.actions : [],
      { engine: 'remote', run: now.tasks_run ?? newId() });
  }
  return true;
}

export async function addAudioTo(rec, blob, durationMs = null) {
  if (!needsAudio(rec)) return true;
  const file = await saveAudio(blob, { recordingId: rec.id, durationMs: durationMs ?? rec.duration_ms ?? null });
  const res = await updateRecording(rec.id, { audio_file_id: file.id }, { reason: 'the watch audio joined the note from your account' });
  return res?.ok !== false;
}
