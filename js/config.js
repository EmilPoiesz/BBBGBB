// The hosted database (Supabase). These keys are public by design: the database's own rules decide who may read
// or change what (supabase/migrations). Never put a secret key (sb_secret_…) or the database password here.
// See docs/ARCHITECTURE.md. Not used by the site yet: it switches over in step 2.
export const SUPABASE = {
  live: { url: 'https://hekhnigcgvtktslvzosc.supabase.co', key: 'sb_publishable_ANOjm1ISH8nfG5BJ64frwA_vUBnPCFd' },
  test: { url: 'https://fhbfzyfddtqogpudyzzt.supabase.co', key: 'sb_publishable_atS8L0hM1joav_6tsAppog_6m7ulc1M' },
};
