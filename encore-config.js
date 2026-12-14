// Encore Live: public Supabase settings. The anon key is SAFE to publish: row-level
// security in supabase/schema.sql decides what it can read or change.
// Steve pastes these from Supabase > Project Settings > API. Never put the service_role key here.
window.ENCORE = {
  supabaseUrl: '',      // e.g. https://abcdefgh.supabase.co
  supabaseAnonKey: '',  // the "anon public" key
  requestDomain: 'encorerequest.com',
  siteUrl: 'https://encoremix.com'
};
