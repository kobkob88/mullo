import { disk } from '../disk.js';
import { account } from '../account.js';
import { LINK } from './keys.js';

export const ORDER = ['folders', 'recordings', 'audio_files', 'transcripts', 'action_items', 'agent_requests', 'activity'];
export const NEEDS = { agent_requests: 10 };

export const link = () => disk.get(LINK, null);

export const SCHEMA_STEP = 15;

const STEP_AGAIN_MS = 10 * 60_000;
const TOP_STEP = Math.max(...Object.values(NEEDS));
let known = null;
export async function serverStep({ fresh = false } = {}) {
  const acct = account();
  const mine = known?.acct === acct;
  if (mine && !fresh && (known.step >= TOP_STEP || Date.now() - known.at < STEP_AGAIN_MS)) return known.step;
  const step = await acct.schemaVersion?.();
  if (step == null) return mine ? known.step : null;
  known = { acct, step, at: Date.now() };
  return step;
}
const knownStep = () => (known?.acct === account() ? known.step : null);
export const stepKnown = () => knownStep();
export const onServer = (table, step = knownStep()) => !(table in NEEDS) || (step ?? 0) >= NEEDS[table];
export const heldBack = (key, step = knownStep()) => !onServer(key.split(':')[0], step);
export function forgetStep() { known = null; }

export function linkState() {
  const held = link();
  if (!held) return 'off';
  return held.userId === account().user()?.id ? 'mine' : 'other';
}
