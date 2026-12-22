export const SURFACES = {
  recordings:      { funnel: 'domain/recordings.js' },
  transcripts:     { funnel: 'domain/transcripts.js' },
  action_items:    { funnel: 'domain/actions.js' },
  folders:         { funnel: 'domain/folders.js' },
  audio_files:     { funnel: 'core/files.js' },
  activity:        { funnel: 'core/audit.js', appendOnly: true },
  agent_requests:  { funnel: 'domain/agent.js' },
};

export const TABLES = Object.keys(SURFACES);

export function assertSurface(table) {
  if (!Object.hasOwn(SURFACES, table)) {
    throw new Error(`Unregistered write surface "${table}" - add it to core/surfaces.js`);
  }
  return SURFACES[table];
}
