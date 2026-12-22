export function newId() {
  return crypto.randomUUID();
}

export async function idFrom(seed) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(seed)))).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function normalizeLabel(label) {
  return String(label ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

export function labelCollision(label, others, selfId = null) {
  const want = normalizeLabel(label);
  if (!want) return 'empty';
  for (const o of others) {
    if (o.id === selfId) continue;
    if (normalizeLabel(o.label) === want) return 'label';
    if (normalizeLabel(o.id) === want) return 'key';
  }
  return null;
}
