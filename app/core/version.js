export const APP_VERSION = 379;

export function shouldReload({ remote, local = APP_VERSION, online, busy }) {
  return Number.isFinite(remote) && remote > local && online === true && !busy;
}

export function createVersionWatch({ fetchVersion, isOnline, isBusy, beforeReload, reload, intervalMs = 5 * 60_000 }) {
  let timer = null;
  let checking = false;

  async function check() {
    if (checking) return false;
    checking = true;
    try {
      const remote = await fetchVersion();
      if (!shouldReload({ remote, online: isOnline(), busy: isBusy() })) return false;
      beforeReload();
      reload();
      return true;
    } catch {
      return false;
    } finally {
      checking = false;
    }
  }

  return {
    check,
    start() {
      if (!timer) timer = setInterval(check, intervalMs);
      return check();
    },
    stop() { clearInterval(timer); timer = null; },
  };
}

export async function fetchPublishedVersion() {
  const res = await fetch('version.txt', { cache: 'no-store' });
  if (!res.ok) throw new Error(`version.txt ${res.status}`);
  return Number.parseInt((await res.text()).trim(), 10);
}
