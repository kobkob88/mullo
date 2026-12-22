const BULLET = /^(?:[-•*·–]|(\d{1,2})[.)])\s+(.+)$/;
const HASH_HEAD = /^#{1,4}\s+(.+)$/;
const plain = (line) => line.replace(/\*\*(.+?)\*\*/g, '$1');
const tidy = (line) => line.trim();

export function inlineParts(text) {
  const out = [];
  const re = /\*\*(.+?)\*\*/g;
  let at = 0;
  for (let m; (m = re.exec(text));) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), bold: false });
    out.push({ text: m[1], bold: true });
    at = re.lastIndex;
  }
  if (at < text.length) out.push({ text: text.slice(at), bold: false });
  return out;
}

export function splitInlineList(line) {
  const parts = line.split(/\s+[-•]\s+/);
  const lead = parts[0];
  const items = parts.slice(1);
  const clear = (items.length >= 2 && /:$/.test(lead.trim())) || items.length >= 3;
  if (!clear) return [line];
  return [lead.trim(), ...items.map((i) => `- ${i.trim()}`)];
}

export function answerBlocks(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!source) return [];
  const lines = source.includes('\n') ? source.split('\n') : splitInlineList(source);
  const blocks = [];
  let list = null;
  for (const raw of lines) {
    const line = tidy(raw);
    if (!line) { list = null; continue; }
    const m = line.match(BULLET);
    if (m) {
      const kind = m[1] ? 'ol' : 'ul';
      if (!list || list.kind !== kind) { list = { kind, items: [] }; blocks.push(list); }
      list.items.push(tidy(m[2]));
      continue;
    }
    list = null;
    const hashed = line.match(HASH_HEAD);
    const bare = plain(hashed ? hashed[1] : line).trim();
    const head = hashed || (bare.length <= 60 && (/:$/.test(bare) || /^\*\*[^*]+\*\*:?$/.test(line)));
    blocks.push(head ? { kind: 'head', text: bare } : { kind: 'p', text: line });
  }
  return blocks;
}
