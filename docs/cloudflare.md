# Cloudflare and Supabase

The hosted app uses a TypeScript Cloudflare Worker and Supabase's HTTPS Data API.
There is no Python runtime, SQLAlchemy connection, Hyperdrive, or container in
the deployment. The React frontend and `/api` routes share the same origin.

## Connect your database

1. In the [Supabase SQL editor](https://supabase.com/dashboard/project/gsqecjjzjmsqnjbhfgzw/sql/new),
   run [supabase-schema.sql](supabase-schema.sql). If you ran an earlier version,
   run this current file again to add the API functions. Existing tables and data
   are preserved. This file initializes the schema; it does not migrate changed
   table definitions in an existing database.
2. Open the project's **Settings → API Keys** and copy a secret key (`sb_secret_…`).
   A legacy `service_role` key also works. A browser publishable/anon key cannot
   call these server-only functions.
3. In Cloudflare, open **Workers & Pages → lyrisketch → Settings → Variables and
   Secrets**. Add an encrypted secret named `SUPABASE_SECRET_KEY`. Paste the key
   directly into that form, never into a source file or chat.
4. Deploy the Worker. `/api/ready` should return `{"ok":true}`. `/api/health` only
   reports Worker availability and whether a key is configured.

The project URL is already configured in `wrangler.jsonc`. You do not need a
database password, connection string, or Hyperdrive configuration.

## Data and transactions

Tables live in a private `songcraft` schema with Row Level Security enabled.
`public.songcraft_api` exposes the application's operations over the Data API.
It uses invoker privileges and can only be executed with the server role. Public
and signed-in browser roles have no execute permission. Frontend code never
receives the server key.

Multi-record operations run inside a single database function call: creating a
song creates its scaffold and initial revision atomically; autosave coalesces
revisions; scaffold changes and deletes retain their guards. Foreign keys cascade
related deletions. The SQL source is `backend/database/supabase_rpc.sql`.

This is currently a shared workspace without user accounts. Use Cloudflare Access
to restrict the site before storing private lyrics. Per-user Supabase Auth and
ownership policies can be added separately.

## Analysis

Saving, editing, projects, drafts, revisions and manual rhyme groups are supported.
Cloud lyric analysis is not enabled yet. Analyze/Compare return an explicit 503
without changing the draft. The frontend receives unscored lines, never fabricated
scores. The old Python analyzer remains available locally for reference; its spaCy
dependency cannot be packaged for Python Workers.

## Develop, test and deploy

```bash
npm --prefix frontend ci
cp .dev.vars.example .dev.vars
# Fill in SUPABASE_SECRET_KEY privately in .dev.vars.
npm --prefix frontend run build
npm --prefix frontend run dev:api
```

In a second terminal run `npm --prefix frontend run dev` and open localhost:5173.
The existing Vite proxy sends `/api` to the Worker on port 8000.

```bash
npm --prefix frontend test
npm --prefix frontend run check:worker
npm --prefix frontend run build
npm --prefix frontend run deploy
```

Cloudflare Builds uses root directory `frontend`, build command `npm run check:worker && npm run build`,
and deploy command `npm run deploy`. Generated binding types are refreshed with
`npm --prefix frontend run types:worker`.

API tests use embedded PostgreSQL (PGlite), exercise the real SQL functions, and
never connect to your Supabase project. The schema export can be regenerated from
the legacy Python models and SQL source with:

```bash
uv run python -m scripts.export_postgres_schema > docs/supabase-schema.sql
```
