import { requestWords, followUpText } from './effects-result.js';

export { requestWords, followUpText };
export const OPEN = ['waiting', 'sent'];
export const SEND_TO_CLAUDE = false;
export function useClaudeNudge() {}
export function claudeWorking() { return {}; }
export function claudeWhere() { return null; }
export async function requestsFor() { return []; }
export async function allRequests() { return []; }
export async function requestsByNote() { return new Map(); }
export async function getRequest() { return null; }
export async function askFollowUp() { return { ok: false, error: 'Not in the public copy' }; }
export async function threadPrior() { return null; }
export async function fileAutoRequest() { return { made: false, cancelled: 0 }; }
export async function closeAnsweredReplies() { return 0; }
export async function cancelAutoRequest() { return false; }
export async function deleteRequestsFor() { return 0; }
