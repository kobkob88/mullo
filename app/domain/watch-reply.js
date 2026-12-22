export const CLOSED_TASK = 'Mullo closed this task';
export function replyForNote() { return null; }
export function claudeReplyFor() { return null; }
export function readyLine(labels = []) { return labels.join(', '); }
export function asksForNote() { return []; }
export function saidFor() { return {}; }
export function copyPrint(copy) { return JSON.stringify(copy) ?? ''; }
export function watchShownStep(shown) { return { send: false, shown: shown ?? {} }; }
