const DEFAULTS = {
  backend: 'local',
  supabaseUrl: null,
  supabaseAnonKey: null,
  bridgeUrl: null,
  aiPlan: null,
  aiKey: null,
  aiOwnKey: null,
  aiOwnSttKey: null,
  ownServer: false,
  mulloSupabaseUrl: null,
  mulloSupabaseAnonKey: null,
};

export async function loadConfig() {
  try {
    const res = await fetch('config.json', { cache: 'no-store' });
    if (res.ok) return { ...DEFAULTS, ...(await res.json()) };
  } catch {  }
  return { ...DEFAULTS };
}

export const bridgeOn = (config) => typeof config?.bridgeUrl === 'string';
