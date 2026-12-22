export const MAX_ERRORS = 20;
export const MAX_MESSAGE = 300;

let list = [];

export function logError(err, where = '') {
  const message = String(err?.message ?? err ?? 'Unknown error').replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE);
  list.push({ at: new Date().toISOString(), message, where: String(where ?? '').slice(0, 80) });
  if (list.length > MAX_ERRORS) list = list.slice(-MAX_ERRORS);
}

export const recentErrors = () => list.map((e) => ({ ...e }));
export function clearErrors() { list = []; }

export function installErrorLog(target = globalThis) {
  target.addEventListener?.('error', (e) => {
    const file = String(e?.filename ?? '').split('/').pop();
    logError(e?.error ?? e?.message, file ? `${file}:${e.lineno ?? ''}` : 'window');
  });
  target.addEventListener?.('unhandledrejection', (e) => logError(e?.reason, 'promise'));
}
