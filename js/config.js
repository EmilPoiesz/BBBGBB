// The hosted database (Supabase). These keys are public by design: the database's own rules decide who may read
// or change what (supabase/migrations). Never put a secret key (sb_secret_…) or the database password here.
// See docs/ARCHITECTURE.md.
export const SUPABASE = {
  live: { url: 'https://hekhnigcgvtktslvzosc.supabase.co', key: 'sb_publishable_ANOjm1ISH8nfG5BJ64frwA_vUBnPCFd' },
  test: { url: 'https://fhbfzyfddtqogpudyzzt.supabase.co', key: 'sb_publishable_atS8L0hM1joav_6tsAppog_6m7ulc1M' },
};

// Where the published site keeps its data: 'github' (data/bbbgbb.json, saved by the scorekeeper with a GitHub key)
// or 'live' (the shared database). Switching to 'live' is step 2's last move.
// On localhost, add ?db=test or ?db=live to the address to use a database (remembered for that tab); ?db=off goes back
// to local test mode.
export const SITE_DATA = 'github';
