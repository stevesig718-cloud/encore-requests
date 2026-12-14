# Encore Live back end (Supabase)

Self-serve dashboard for DJs and bands: `act.html` (sign in, profile, logo, defaults, tonight switch, link + QR).
Guest short links: `encorerequest.com/<name>` → Cloudflare redirect → `encoremix.com/r/?a=<name>`.

## One-time setup (Steve)
1. supabase.com → New project "Encore" (keep the database password yourself).
2. SQL Editor → paste `supabase/schema.sql` → Run.
3. Project Settings → API: copy the Project URL and the **anon public** key into `encore-config.js` (never the service_role key).
4. Authentication → URL Configuration: Site URL `https://encoremix.com`; Redirect URLs add `https://encoremix.com/act.html` and `https://stevesig718-cloud.github.io/encore-requests/act.html`.
5. Authentication → Providers: Email on (confirm email on). Google: needs a Google Cloud OAuth client (Web), redirect URI `https://<project>.supabase.co/auth/v1/callback`; paste its Client ID and Secret into Supabase.
6. Sign in once at act.html, then make yourself admin in SQL Editor:
   `insert into admins(user_id) select id from auth.users where email = 'YOUR EMAIL';`

## Invite a tester
SQL Editor: `insert into invites(note) values ('Name - acoustic duo') returning code;` and send them the code plus `https://encoremix.com/act.html`.
(An admin screen for this comes in Phase 4.)

## Booyah! bridge
Until Booyah! moves to the new request page, its short link forwards to the current page:
`update acts set legacy_link = '<current full Booyah request link>' where handle = 'booyah';`

## Data separation
Every table has row-level security. Members see and edit only their own act; guests read only the `acts_public` view; acts are created only by redeeming an invite (`claim_invite`). Logos live in the public `logos` bucket, one folder per act id, writable only by that act's members.
