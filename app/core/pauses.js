export const PAUSE_REASONS = ['person', 'call'];
const MAX_PAUSES = 200;
export const MIN_CALL_MS = 2000;
const MAX_MS = 24 * 3_600_000;

const whole = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_MS ? Math.round(v) : null);

export function cleanPauses(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((p) => ({ at_ms: whole(p?.at_ms), length_ms: whole(p?.length_ms), reason: PAUSE_REASONS.includes(p?.reason) ? p.reason : 'person' }))
    .filter((p) => p.at_ms !== null && p.length_ms !== null && p.length_ms > 0)
    .filter((p) => p.reason !== 'call' || p.length_ms >= MIN_CALL_MS)
    .sort((a, b) => a.at_ms - b.at_ms)
    .slice(0, MAX_PAUSES);
}

export function pauseLength(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
}

export const pauseLabel = (p) => `Paused ${pauseLength(p.length_ms)}${p.reason === 'call' ? ', call' : ''}`;

function clock(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const two = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

export function callNote(pauses) {
  const calls = cleanPauses(pauses).filter((p) => p.reason === 'call');
  if (!calls.length) return null;
  const at = calls.slice(0, 3).map((p) => clock(p.at_ms));
  const more = calls.length > 3 ? ` and ${calls.length - 3} more` : '';
  return `Paused for ${calls.length === 1 ? 'a call' : 'calls'} at ${at.length > 1 ? `${at.slice(0, -1).join(', ')} and ${at.at(-1)}` : at[0]}${more}`;
}

export function placePauses(segments, pauses, cut = null) {
  const list = segments ?? [];
  const before = new Map();
  const after = [];
  const inside = new Map();
  if (!list.length || !list.every((s) => Number.isFinite(s?.start_ms))) return { before, after, inside };
  const kept = (p) => (cut?.from_ms == null || p.at_ms >= cut.from_ms) && (cut?.to_ms == null || p.at_ms < cut.to_ms);
  for (const p of cleanPauses(pauses).filter(kept)) {
    const i = list.findIndex((s) => s.start_ms >= p.at_ms);
    const holder = i < 0 ? list.length - 1 : i - 1;
    const line = holder >= 0 ? list[holder] : null;
    const at = line && Number.isFinite(line.end_ms) && p.at_ms < line.end_ms
      ? splitAt(line.text, (p.at_ms - line.start_ms) / (line.end_ms - line.start_ms)) : null;
    if (at != null) inside.set(holder, [...(inside.get(holder) ?? []), { pause: p, at }]);
    else if (i < 0) after.push(p);
    else before.set(i, [...(before.get(i) ?? []), p]);
  }
  return { before, after, inside };
}

export function splitAt(text, share) {
  const t = String(text ?? '');
  if (!t.trim() || !Number.isFinite(share)) return null;
  const want = Math.max(0, Math.min(1, share)) * t.length;
  const near = (re) => {
    let best = null;
    for (const m of t.matchAll(re)) {
      const at = m.index + m[0].length;
      if (at <= 0 || at >= t.length) continue;
      if (best == null || Math.abs(at - want) < Math.abs(best - want)) best = at;
    }
    return best;
  };
  const sentence = near(/[.!?؟。]+["')\]]*\s+/g);
  if (sentence != null && Math.abs(sentence - want) <= t.length / 4) return sentence;
  return near(/\s+/g);
}

export function withPauseLines(segments, pauses) {
  const list = segments ?? [];
  const { before, after, inside } = placePauses(list, pauses);
  if (!before.size && !after.length && !inside.size) return list;
  const gap = (p) => ({ start_ms: p.at_ms, gap: true, text: `(${pauseLabel(p)}: the recording was paused here, nothing was recorded)` });
  const parts = (s, i) => {
    const cuts = (inside.get(i) ?? []).slice().sort((a, b) => a.at - b.at);
    if (!cuts.length) return [s];
    const out = [];
    let from = 0;
    let start = s.start_ms;
    for (const { pause, at } of cuts) {
      if (at > from) out.push({ ...s, start_ms: start, text: s.text.slice(from, at).trim() });
      out.push(gap(pause));
      from = at;
      start = pause.at_ms;
    }
    out.push({ ...s, start_ms: start, text: s.text.slice(from).trim() });
    return out;
  };
  return [...list.flatMap((s, i) => [...(before.get(i) ?? []).map(gap), ...parts(s, i)]), ...after.map(gap)];
}
