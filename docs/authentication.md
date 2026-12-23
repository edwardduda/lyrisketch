# Email accounts and private workspaces

The hosted React/Cloudflare app uses Supabase Auth for passwords, email confirmation,
password recovery, and session refresh. Signup collects only first name, last name,
email, and password. The root page is the login screen; a confirmed session opens
the lyric workspace. The legacy Python/SQLite app remains a separate local tool.

## Production setup and cutover

The configured project is `gsqecjjzjmsqnjbhfgzw`; the production site is
`https://lyrisketch.com`. The initial email-authentication migration was applied
through the project's authenticated Supabase dashboard on October 22, 2026. The
connected MCP/CLI account belongs to a different organization, so future management
through those tools requires switching to the account that owns this project.

Before this migration, workspace rows and function definitions were backed up to
`/tmp/songcraft-before-email-auth-20261022.json` with owner-only file permissions.
The original workspace contained 4 projects, 7 songs, 10 drafts, 17 revisions,
133 analysis profiles, and 1 rhyme override. Legacy projects remain unowned.

1. Inspect the project's live tables, functions, policies, Auth users, and Auth
   settings against the checked-in schema. Take a database backup before cutover.
2. Under **Authentication**, enable email/password and public signup, require
   **Confirm email**, and set the minimum password length to **8**. Leave anonymous
   signup disabled. Passwords stay in Supabase Auth, never in application tables.
3. Set **Site URL** to the production website origin. Allow these exact redirect
   URLs: `https://lyrisketch.com/auth/callback`,
   `https://lyrisketch.edward-duda1.workers.dev/auth/callback`,
   `http://localhost:5173/auth/callback`, and `http://127.0.0.1:5173/auth/callback`.
4. In [Supabase SMTP settings](https://supabase.com/dashboard/project/gsqecjjzjmsqnjbhfgzw/auth/smtp),
   enable custom SMTP after verifying `mail.lyrisketch.com` in Resend. Use
   `LyriSketch <hello@mail.lyrisketch.com>`, host `smtp.resend.com`, port `465`,
   username `resend`, and a Resend sending key in the password field. Keep the
   key out of application code. Disable click tracking to preserve auth links.
   See [Resend's setup guide](https://resend.com/docs/send-with-supabase-smtp).
   Save SMTP before customizing hosted templates. Use the subjects in
   [config.toml](../supabase/config.toml) and HTML in [templates](../supabase/templates/)
   for Invite user, Confirm signup, and Reset password. Keep `{{ .ConfirmationURL }}`
   intact. Signup and recovery use the SDK's implicit flow and return to
   `/auth/callback`. Local template edits do not update the hosted project.
5. Configure the Worker with `SUPABASE_URL` (already in `wrangler.jsonc`),
   `SUPABASE_PUBLISHABLE_KEY` (a publishable key, or legacy **anon** key), and
   encrypted `SUPABASE_SECRET_KEY` (a secret or legacy **service_role** key).
   Enter keys directly in Cloudflare settings, not in source files or chat.
   `/api/auth/config` returns only the URL and public key. Never put a server key
   in the publishable-key setting; the endpoint rejects known server-key formats.
6. For an existing installation, review and apply
   [the incremental migration](../supabase/migrations/20261021195800_email_login_private_workspaces.sql).
   For a fresh installation, use [supabase-schema.sql](supabase-schema.sql) instead.
   Keep `songcraft` out of the Data API's exposed schemas; only the public RPC
   endpoints need exposure.
7. Coordinate migration and deployment in a short maintenance window. The migration
   immediately revokes the old unrestricted service-role application RPC, so the
   previous Worker fails closed until the authenticated Worker is deployed.
   Database changes and production deployment are separate approval steps.
8. After deployment approval, deploy with the existing frontend command (which
   preserves dashboard variables). Verify `/api/health` and `/api/auth/config`
   without a session; `/api/projects` must return `401`. Run Supabase security and
   performance advisors after migration. Test real confirmation/recovery delivery
   using an approved project-team address, and verify a second account sees no
   content from the first. Do not create or delete live test content without approval.

Rollback should keep the restrictive database permissions in place. Restoring the
old unauthenticated Worker does not restore access to the workspace; do not restore
the old shared-workspace grants to work around a deployment failure.

## Data ownership

`songcraft.profiles.id` references `auth.users.id`. A private signup trigger trims
and validates names and creates the profile. Names are display data, not authorization
claims. Existing Auth users with complete name metadata receive a profile during
migration; users without it display their email as an account label.

Projects have an indexed, immutable-to-users `owner_id`. Existing shared projects
keep a **null owner**, preserving their songs, drafts, revisions, cached analyses,
and rhyme overrides without exposing them to new accounts. Nothing is automatically
assigned to the first person to register, and new accounts start empty. Later owner
assignment is a separate administrative action.

Regular RPC calls use the caller's access token and `SECURITY INVOKER`. RLS follows
project → song → draft ownership; insert/update policies validate destination parents
too. A private fixed-search-path function checks confirmation against `auth.users`,
so user-editable metadata cannot bypass confirmation. Unconfirmed and anonymous
accounts cannot read application data even through direct authenticated RPC calls.

Only the Worker can call `public.songcraft_commit_analysis`. It passes the user ID
returned by Supabase's authenticated user lookup, never an ID from a browser body.
The SQL rechecks confirmed-user ownership under locks before writing the draft or
its same-song scaffold. Browser roles cannot write cached analysis profiles.

## Sessions and verification

The Supabase browser client persists and refreshes sessions. The Worker validates
each protected request with Supabase Auth. Login initialization and account checking
finish before the workspace mounts. Each account mount owns a separate query cache;
account changes abort requests and invalidate late responses. Editor saves capture
their originating session and cannot run against a replacement account.

Intentional sign-out freezes editing, waits for pending autosaves, and signs out of
the current browser. A save failure leaves the workspace open with a retry message.
Session expiry removes private content immediately. Recovery sessions show the new
password form before mounting the workspace, survive a tab refresh, and sign out
after a successful reset. Email-link credentials are removed from the current URL.

```bash
npm --prefix frontend test
npm --prefix frontend run check:worker
npm --prefix frontend run lint
npm --prefix frontend run build
```

The PostgreSQL tests use PGlite with a minimal local Auth schema. They exercise real
RLS/SQL with two confirmed users, an unconfirmed user, and unowned legacy data, as
well as incremental migration/reapplication, revisions, copying, moving, and analysis
snapshot guards. DOM tests mock Supabase network calls to cover forms, callbacks,
session restoration, account switching, expiry, and sign-out during save failures.
These checks do not replace real email delivery and live Supabase advisor checks.
