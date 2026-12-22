export function openSupabaseDriver(config) {
  if (!config?.supabaseUrl || !config?.supabaseAnonKey) {
    throw new Error('Supabase is not configured - set supabaseUrl and supabaseAnonKey in config.json');
  }
  throw new Error('Supabase driver not implemented yet - see the contract in core/drivers/supabase.js');
}
