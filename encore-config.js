// Encore Live: public Supabase settings. The anon key is SAFE to publish: row-level
// security in supabase/schema.sql decides what it can read or change.
// Steve pastes these from Supabase > Project Settings > API. Never put the service_role key here.
window.ENCORE = {
  supabaseUrl: 'https://hfixcmggttghuusfhmwq.supabase.co',
  supabaseAnonKey: 'sb_publishable_3IwNZfmxhE-rnNUecAoeAA_orHrgHQP',  // publishable key (safe in a browser)
  requestDomain: 'encorerequest.com',
  siteUrl: 'https://encoremix.com',
  googleSignIn: true
  ,planOn: false   // true = every act sees "Events and planning" (Encore Plan) on its dashboard. Encore admins always see it.
  ,plans: null   // { pro: '$10/month' } once the membership can be bought (supabase/README.md, Phase 11). null = "coming soon".
  ,stripePublishableKey: ''   // pk_test_... or pk_live_... from Stripe (safe in a browser). Empty = card tips hidden.
};
