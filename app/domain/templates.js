export const TEMPLATES = [
  {
    id: 'general', label: 'General',
    blocks: [
      { heading: 'Overview', kind: 'overview' },
      { heading: 'Key points', kind: 'key_points' },
      { heading: 'Next steps', kind: 'actions' },
    ],
  },
  {
    id: 'meeting', label: 'Meeting',
    blocks: [
      { heading: 'Overview', kind: 'overview' },
      { heading: 'Decisions', kind: 'decisions' },
      { heading: 'Discussion', kind: 'key_points' },
      { heading: 'Action items', kind: 'actions' },
    ],
  },
  {
    id: 'call', label: 'Phone call',
    blocks: [
      { heading: 'What it was about', kind: 'overview' },
      { heading: 'Highlights', kind: 'key_points' },
      { heading: 'Follow-ups', kind: 'actions' },
    ],
  },
  {
    id: 'voice_note', label: 'Voice note',
    blocks: [
      { heading: 'Note', kind: 'overview' },
      { heading: 'To do', kind: 'actions' },
    ],
  },
  {
    id: 'lecture', label: 'Lecture / learning',
    blocks: [
      { heading: 'Topic', kind: 'overview' },
      { heading: 'Main ideas', kind: 'key_points' },
      { heading: 'To look up', kind: 'actions' },
    ],
  },
];

export const LONG_MEETING_MINUTES = 20;
export function formatForLength(template, durationMs, longFromMinutes = LONG_MEETING_MINUTES) {
  const from = Number(longFromMinutes);
  if (template !== 'voice_note' || !(from > 0) || !(Number(durationMs) >= from * 60_000)) return template;
  return 'meeting';
}

export const BLOCK_KINDS = ['overview', 'key_points', 'decisions', 'actions', 'custom'];
export const MAX_CUSTOM_TEMPLATES = 10;
export const MAX_BLOCKS = 8;
export const STYLE_MAX = 300;
const CUSTOM_ID = /^c_[a-z0-9]{4,24}$/;

const line = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

export function cleanTemplate(raw) {
  if (!raw || typeof raw !== 'object' || !CUSTOM_ID.test(String(raw.id ?? ''))) return null;
  const label = line(raw.label, 40);
  let tasks = false;
  const blocks = (Array.isArray(raw.blocks) ? raw.blocks : [])
    .map((b) => ({ heading: line(b?.heading, 40), kind: BLOCK_KINDS.includes(b?.kind) ? b.kind : 'custom', hint: line(b?.hint, 200) }))
    .filter((b) => {
      if (!b.heading) return false;
      if (b.kind !== 'actions') return true;
      if (tasks) return false;
      tasks = true;
      return true;
    })
    .slice(0, MAX_BLOCKS)
    .map((b) => (b.hint ? b : { heading: b.heading, kind: b.kind }));
  if (!label || !blocks.length) return null;
  const style = line(raw.style, STYLE_MAX);
  return { id: raw.id, label, custom: true, blocks, ...(style ? { style } : {}) };
}

export function templateById(id, custom = []) {
  return custom.find((t) => t.id === id) ?? TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
}

export function resolveTemplate(template) {
  if (template && typeof template === 'object') return cleanTemplate(template) ?? TEMPLATES[0];
  return templateById(template);
}

const TASK_HEADINGS = /^(?:to ?do|tasks|action items|next steps|משימות|לעשות|מה לעשות)$/i;

export function parseTemplateText({ id, label, text, withTasks = true, style }) {
  const blocks = [];
  for (const raw of String(text ?? '').split(/\n+/)) {
    const m = /^\s*([^:]+?)\s*(?::\s*(.*))?$/.exec(raw);
    if (!m || !m[1].trim()) continue;
    if (TASK_HEADINGS.test(m[1].trim()) && !m[2]) continue;
    blocks.push({ heading: m[1], kind: 'custom', hint: m[2] ?? '' });
  }
  if (withTasks) blocks.push({ heading: 'To do', kind: 'actions' });
  return cleanTemplate({ id, label, blocks, style });
}

export function instructionLines(text) {
  return String(text ?? '').split(/\n+/).map((l) => l.trim())
    .filter((l) => l && !l.includes(':') && !TASK_HEADINGS.test(l) && (l.includes(',') || l.split(/\s+/).length > 4));
}

export function templateText(t) {
  return t.blocks.filter((b) => b.kind !== 'actions').map((b) => (b.hint ? `${b.heading}: ${b.hint}` : b.heading)).join('\n');
}
