# Database changes

Every change to the database is a file in `supabase/migrations/`. GitHub applies new files for you:

| Branch | Goes to | When |
| --- | --- | --- |
| `dev` | the staging Supabase project | straight away |
| `main` | production | after Robin taps **Approve** in the GitHub app |

Changed Edge Functions in `supabase/functions/` are deployed the same way. The workflow is
`.github/workflows/database.yml`.

Nobody runs SQL by hand in the dashboard any more. A change made there is invisible to staging,
to the backups' restore drill and to the next person reading the repo.

## Adding a change

1. Make a new file named `<YYYYMMDDHHMMSS>_<what-it-does>.sql`, with the time now in UTC, or run
   `supabase migration new what-it-does`. Files run in name order, and each one runs once.
2. Never edit a file that has already been applied. Write a new one that changes it.
3. Write it so it can run on a database that already has everything before it: `create or replace`
   for functions, `if not exists` / `if exists` where it helps.
4. Open the pull request into `dev`. After merging, check the **Database and functions** run in the
   Actions tab, then try the change on dev.merlyreads.com.
5. Merge `dev` into `main`. The production run waits for approval; approve it, and the change is live.

`20261213000000_baseline.sql` is the schema as it stood on 13 December 2026. The files after it
are the changes made since. Applied in order to an empty database they build the same schema as
production (checked on 2026-12-18).

Tests in `supabase/tests/` run against a local copy; see `docs/screenshots/setup-db.sh` for a
throwaway Postgres with all migrations applied.

## One-time setup

### GitHub

In the repository's Settings → Environments:

1. Create **staging**. Add:
   - secret `SUPABASE_ACCESS_TOKEN`: a personal access token from supabase.com → Account → Access Tokens
   - secret `SUPABASE_DB_PASSWORD`: the staging project's database password
   - variable `SUPABASE_PROJECT_REF`: the staging project's id (the part before `.supabase.co`)
2. Create **production** the same way, with production's password and `qsaoilwlnczdqjflhlnk`.
   Tick **Required reviewers** and add robinwibom, and limit deployment branches to `main`.

Until an environment has all three, its runs say "not set up yet" and change nothing.

### Production: adopt the migration history (once)

Production was built by hand, so its migration history lists 48 versions that don't match these
files. Before the first push to `main` that touches `supabase/`, run
**Actions → Adopt migration history → Run workflow** and approve it. It rewrites only the
history list (`supabase_migrations.schema_migrations`), not tables or data, and ends with a
dry run that should say the database is up to date.

### Staging

1. Create a new Supabase project (Free), region eu-west-1, named `merly-staging`.
2. Fill in the staging environment in GitHub (above), then run **Actions → Database and functions →
   Run workflow** on `dev`. It applies every migration to the empty project and deploys the functions.
3. In the staging SQL editor, once:
   ```sql
   select vault.create_secret('<any long random text>', 'pin_pepper');
   ```
   Then create your account on dev.merlyreads.com and make yourself a service admin:
   ```sql
   insert into public.service_admins (member_id) select id from public.members where username = '<yours>';
   ```
4. Edge Function secrets (Project Settings → Edge Functions): `HARDCOVER_TOKEN` (same as
   production) and `SITE_URL` = `https://dev.merlyreads.com/`.
5. Authentication → Sign In / Providers: turn on anonymous sign-ins, like production.
6. Put the staging URL and publishable key in `STAGING` in `config.js`.
   dev.merlyreads.com uses production until then.

Staging holds made-up data only. Never copy production members into it.
