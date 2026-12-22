const TAIL_ROOM_MS = 90_000;

export function missingTail(segments, durationMs, speech = null, { coverage = 90 } = {}) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return null;
  const lastMs = (segments ?? []).findLast((s) => s?.start_ms != null)?.start_ms;
  if (lastMs == null) return null;
  const heardMs = speech?.ranges?.length ? Math.min(durationMs, speech.ranges.at(-1)[1]) : durationMs;
  const room = Math.max(durationMs * (1 - coverage / 100), TAIL_ROOM_MS);
  return heardMs - lastMs > room ? { lastMs, heardMs } : null;
}
