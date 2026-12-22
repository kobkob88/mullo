import { nextStamp } from '../clock.js';

export { nextStamp };

export function applyPut(existing, incoming, expected) {
  if (expected != null) {
    if (!existing) return { ok: false, conflict: true, reason: 'gone', current: null };
    if (existing.updated_at !== expected) return { ok: false, conflict: true, reason: 'stale', current: existing };
  }
  const stamp = nextStamp();
  const row = {
    ...(existing ?? {}),
    ...incoming,
    created_at: existing?.created_at ?? incoming.created_at ?? stamp,
    updated_at: stamp,
  };
  return { ok: true, row, previous: existing ?? null };
}

export function applyDelete(existing, expected) {
  if (!existing) return { ok: false, missing: true };
  if (expected != null && existing.updated_at !== expected) {
    return { ok: false, conflict: true, reason: 'stale', current: existing };
  }
  return { ok: true, deleted: true, previous: existing };
}
