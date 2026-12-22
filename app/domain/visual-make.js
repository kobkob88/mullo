import { getRecording, updateRecording } from './recordings.js';
import { transcriptFor } from './transcripts.js';
import { actionsFor } from './actions.js';
import { cleanVisual, visualPayload, visualDueAfterSummary, noteLengthMs, visualSource, VISUAL_MIN_MS } from './visual.js';
import { basisOf, patchFromSummary, addOverride } from './visual-edits.js';
import { knownPlan } from '../core/ai-plan.js';
import { mulloAccount } from '../core/account.js';
import { emit } from '../core/bus.js';
import { getSettings } from '../core/settings.js';

let engine = null;
const running = new Set();

export function useVisual(e) { engine = typeof e?.visual === 'function' ? e : null; }

export function visualTester() {
  try { return Boolean(knownPlan(mulloAccount()?.user?.()?.id)?.admin); } catch { return false; }
}

export const visualRunning = (id) => running.has(id);

const taskLabels = async (id) => (await actionsFor(id)).filter((a) => a.status !== 'cancelled').map((a) => a.label);

export async function makeVisual(id, { auto = false } = {}) {
  if (!engine || !visualTester()) return { ok: false, why: 'off' };
  if (running.has(id)) return { ok: false, why: 'busy' };
  const rec = await getRecording(id);
  if (!rec || rec.transcript_only || !rec.summary?.blocks?.length) return { ok: false, why: 'empty' };
  const segments = (await transcriptFor(id))?.segments ?? [];
  if (!segments.length || noteLengthMs(rec, segments) < VISUAL_MIN_MS) return { ok: false, why: 'short' };
  if (auto && !visualDueAfterSummary(rec, segments, { tester: true })) return { ok: false, why: 'seen' };
  const tasks = await taskLabels(id);
  running.add(id);
  emit('visual', { id });
  try {
    const answer = await engine.visual(visualPayload(rec, segments, { vocabulary: getSettings().vocabulary ?? [], tasks }));
    const visual = cleanVisual(answer, { durationMs: noteLengthMs(rec, segments) });
    if (!visual) throw Object.assign(new Error('Nothing in the answer could be drawn.'), { code: 'visual_empty' });
    const fresh = await getRecording(id);
    const saved = await updateRecording(id, {
      visual: {
        ...visual, made_at: new Date().toISOString(), source: visualSource(rec, tasks), basis: basisOf(rec, tasks),
        ...(fresh?.visual?.overrides?.length ? { overrides: fresh.visual.overrides } : {}),
        ...(Number.isFinite(answer?.dropped) ? { dropped: answer.dropped } : {}),
      },
      visual_state: null,
    }, { expected: fresh?.updated_at, reason: 'made a visual summary' });
    return saved?.ok === false ? { ok: false, why: 'busy' } : { ok: true, visual };
  } catch (err) {
    const fresh = await getRecording(id).catch(() => null);
    if (fresh) {
      await updateRecording(id, { visual_state: { ...(fresh.visual_state ?? {}), tried: true, at: new Date().toISOString(), code: err?.code ?? null } },
        { expected: fresh.updated_at, reason: 'visual summary failed' }).catch(() => {});
    }
    return { ok: false, why: 'failed', error: err?.message ?? String(err), code: err?.code ?? null };
  } finally {
    running.delete(id);
    emit('visual', { id });
  }
}

export async function followEdits(id) {
  if (!visualTester()) return 'none';
  const rec = await getRecording(id);
  if (!rec?.visual || running.has(id)) return 'none';
  const tasks = await taskLabels(id);
  const source = visualSource(rec, tasks);
  if (rec.visual.source === source) return 'current';
  if (!rec.visual.source) {
    await updateRecording(id, { visual: { ...rec.visual, source, basis: basisOf(rec, tasks) } }, { expected: rec.updated_at, reason: 'visual summary noted its source' });
    return 'current';
  }
  const patch = Array.isArray(rec.visual.basis) ? patchFromSummary(cleanVisual(rec.visual), rec.visual.basis, basisOf(rec, tasks)) : null;
  if (patch) {
    const res = await updateRecording(id, { visual: { ...rec.visual, ...patch.visual, source, basis: basisOf(rec, tasks) } },
      { expected: rec.updated_at, reason: 'visual summary follows your edit' });
    if (res?.ok !== false) { emit('visual', { id }); return 'patched'; }
  }
  return 'stale';
}

export async function editVisual(id, change) {
  const rec = await getRecording(id);
  const base = cleanVisual(rec?.visual);
  if (!base) return { ok: false };
  const overrides = addOverride(base, rec.visual.overrides, change);
  if (!overrides) return { ok: false };
  const res = await updateRecording(id, { visual: { ...rec.visual, overrides } }, { expected: rec.updated_at, reason: 'edited the visual summary' });
  return { ok: res?.ok !== false, before: rec.visual.overrides ?? [] };
}

export async function restoreOverrides(id, overrides) {
  const rec = await getRecording(id);
  if (!rec?.visual) return { ok: false };
  const res = await updateRecording(id, { visual: { ...rec.visual, overrides } }, { expected: rec.updated_at, reason: 'undid a visual edit' });
  return { ok: res?.ok !== false };
}
