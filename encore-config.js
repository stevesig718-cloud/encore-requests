// Encore Live: public Supabase settings. The anon key is SAFE to publish: row-level
// security in supabase/schema.sql decides what it can read or change.
// Steve pastes these from Supabase > Project Settings > API. Never put the service_role key here.
window.ENCORE = {
  supabaseUrl: 'https://hfixcmggttghuusfhmwq.supabase.co',
  supabaseAnonKey: 'sb_publishable_3IwNZfmxhE-rnNUecAoeAA_orHrgHQP',  // publishable key (safe in a browser)
  requestDomain: 'encorerequest.com',
  siteUrl: 'https://encoremix.com',
  googleSignIn: false   // turn on after the Google provider is set up in Supabase
};
