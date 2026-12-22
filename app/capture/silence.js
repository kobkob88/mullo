const WINDOW_MS = 50;
const ABOVE_FLOOR_DB = 12;
const MIN_LOUD_DB = -55;
const MIN_SPEECH_MS = 400;
const CHECK_UP_TO_MS = 3 * 60_000;

const db = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

const JOIN_MS = 1000;

export const WATCH_EDGES = { startMs: 400, endMs: 300 };

export function speechInSamples(samples, sampleRate, edges = null) {
  const size = Math.max(1, Math.round((sampleRate * WINDOW_MS) / 1000));
  const levels = [];
  for (let i = 0; i + size <= samples.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j += 1) sum += samples[j] * samples[j];
    levels.push(db(Math.sqrt(sum / size)));
  }
  const audioMs = levels.length * WINDOW_MS;
  if (!levels.length) return { speech: false, speechMs: 0, floorDb: -Infinity, peakDb: -Infinity, audioMs, ranges: [] };
  const sorted = [...levels].sort((a, b) => a - b);
  const floorDb = sorted[Math.floor(sorted.length * 0.1)];
  const peakDb = sorted[sorted.length - 1];
  const ranges = [];
  const countFrom = edges?.startMs ?? 0;
  const countTo = audioMs - (edges?.endMs ?? 0);
  let loud = 0;
  levels.forEach((l, i) => {
    if (l < MIN_LOUD_DB || l < floorDb + ABOVE_FLOOR_DB) return;
    const start = i * WINDOW_MS;
    if (start >= countFrom && start + WINDOW_MS <= countTo) loud += 1;
    const last = ranges[ranges.length - 1];
    if (last && start - last[1] < JOIN_MS) last[1] = start + WINDOW_MS;
    else ranges.push([start, start + WINDOW_MS]);
  });
  const speechMs = loud * WINDOW_MS;
  return { speech: speechMs >= MIN_SPEECH_MS, speechMs, floorDb: round(floorDb), peakDb: round(peakDb), audioMs, ranges };
}

const round = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);

export async function checkSpeech(blob, { durationMs = null, watch = false } = {}) {
  if (Number.isFinite(durationMs) && durationMs > CHECK_UP_TO_MS) return { speech: true, checked: false };
  const Offline = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
  if (!Offline || !blob?.arrayBuffer) return { speech: true, checked: false };
  try {
    const audio = await new Offline(1, 1, 8000).decodeAudioData(await blob.arrayBuffer());
    if (audio.duration * 1000 > CHECK_UP_TO_MS + 5000) return { speech: true, checked: false };
    return { ...speechInSamples(audio.getChannelData(0), audio.sampleRate, watch ? WATCH_EDGES : null), checked: true };
  } catch {
    return { speech: true, checked: false };
  }
}
