export const COLUMNS = {
  folders: ['id', 'label', 'created_at'],
  recordings: ['id', 'title', 'title_edited', 'source', 'external_id', 'recorded_at', 'local_date', 'duration_ms', 'language',
    'template', 'status', 'folder_id', 'summary', 'sections', 'audio_file_id', 'engine', 'flags', 'created_at'],
  audio_files: ['id', 'recording_id', 'mime', 'bytes', 'duration_ms', 'supersedes', 'storage', 'created_at'],
  transcripts: ['id', 'recording_id', 'language', 'origin', 'segments', 'created_at'],
  action_items: ['id', 'recording_id', 'label', 'type', 'priority', 'status', 'due_date', 'context', 'origin', 'source',
    'external_id', 'payload', 'edited', 'completed_at', 'created_at'],
  agent_requests: ['id', 'recording_id', 'instruction', 'agent', 'runner', 'state', 'sent_at', 'done_at', 'created_at'],
  activity: ['id', 'at', 'seq', 'actor', 'action', 'table', 'record_id', 'before', 'after', 'reason', 'batch'],
};
const NEVER_SENT = new Set(['owner_id', 'updated_at', 'extra']);
const FILL = {
  recordings: { title_edited: false, sections: [], flags: [] },
  action_items: { edited: false, source: 'device' },
  transcripts: { segments: [] },
  agent_requests: { agent: 'claude', runner: 'send', state: 'waiting' },
};
const WHOLE = new Set(['duration_ms', 'bytes']);

export function toServerRow(table, row) {
  const cols = COLUMNS[table];
  const out = {};
  for (const c of cols) {
    let v = row[c] ?? FILL[table]?.[c] ?? null;
    if (WHOLE.has(c) && typeof v === 'number') v = Math.round(v);
    out[c] = v;
  }
  if (table !== 'activity') {
    const extra = { ...(row.extra ?? {}) };
    for (const [k, v] of Object.entries(row)) if (!cols.includes(k) && !NEVER_SENT.has(k)) extra[k] = v;
    out.extra = extra;
  }
  return out;
}

export function fromServerRow(table, row) {
  const { extra, received_at: _r, ...rest } = row;
  if (table === 'activity') { delete rest.owner_id; return rest; }
  return { ...(extra ?? {}), ...rest };
}
