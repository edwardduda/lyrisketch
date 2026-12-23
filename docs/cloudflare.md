# Cloudflare and Supabase

The hosted app uses a TypeScript Cloudflare Worker and Supabase's HTTPS Data API.
There is no Python runtime, SQLAlchemy connection, Hyperdrive, or container in
the deployment. The React frontend and `/api` routes share the same origin.

## Web rhyme assets

Pull Git LFS before the web build. Vite splits the shared FP16 vectors into files of
at most 20 MiB. Serve `/rhyme-model/*` directly from static assets, outside the API
routes. These files are public and content-addressed. Deploy the full `dist`
directory together so the worker can find the files for its version.
See [web rhyme search](../frontend/rhyme-model/README.md) for regeneration and testing.

## Connect your database

1. In the [Supabase SQL editor](https://supabase.com/dashboard/project/gsqecjjzjmsqnjbhfgzw/sql/new),
   run [supabase-schema.sql](supabase-schema.sql). If you ran an earlier version,
   run this current file again to add the API functions. Existing tables and data
   are preserved. This file initializes the schema; it does not migrate changed
   table definitions in an existing database.
2. Follow [authentication.md](authentication.md) to configure email confirmation,
   password requirements, redirect URLs, and the browser publishable key. Open the
   project's **Settings → API Keys** and copy a secret key (`sb_secret_…`).
   A legacy `service_role` key also works. A browser publishable/anon key cannot
   write the server-only analysis cache.
3. In Cloudflare, open **Workers & Pages → lyrisketch → Settings → Variables and
   Secrets**. Add an encrypted secret named `SUPABASE_SECRET_KEY`. Paste the key
   directly into that form, never into a source file or chat.
4. After deployment approval, deploy the Worker. `/api/ready` should return
   `{"ok":true}` with a confirmed user's bearer token; without one it returns 401.
   `/api/health` remains public and reports Worker availability.

The project URL is already configured in `wrangler.jsonc`. You do not need a
database password, connection string, or Hyperdrive configuration.

## Data and transactions

Tables live in a private `songcraft` schema with Row Level Security enabled.
`public.songcraft_api` exposes the application's operations over the Data API.
It uses invoker privileges with the signed-in user's JWT and ownership policies.
The old unrestricted service-role application RPC is revoked. Analysis writes use
a separate service-only RPC that checks the verified user's ownership before
committing. Frontend code never receives the server key.

Multi-record operations run inside a single database function call: creating a
song creates its scaffold and initial revision atomically; autosave coalesces
revisions; scaffold changes and deletes retain their guards. Foreign keys cascade
related deletions. The SQL source is `backend/database/supabase_rpc.sql`.

Each confirmed account has a private workspace. Existing shared content stays
unowned and private until explicitly assigned by an administrator. See
[authentication.md](authentication.md) for the coordinated migration/cutover steps.

## Analysis

Analyze, Compare, word pronunciation lookup, syllable counts and variants, stress,
meter, POS shape, section rhyme schemes and manual rhyme groups run in the
TypeScript Worker. No Python server or external AI API is required.

The bundled CMU pronunciation dictionary retains the local analyzer's exact
syllable boundaries. Derived suffixes/compounds and unknown-word estimates are
available; estimated pronunciations retain their lower confidence. Contextual
POS tags come from [Wink NLP](https://winkjs.org/wink-nlp/processing-pipeline.html)
instead of spaCy, so grammar tags and scores can differ from the local Python
analyzer. A separate analyzer version prevents mixing their cached profiles.
The dictionary and its license are committed under `frontend/cloudflare/data/`;
regenerate with `uv run python -m scripts.export_worker_dictionary` when updating
CMUdict or syllabify. Deployment does not require Python.

Results persist in Supabase's existing `line_analyses` table. GET analysis only
reads stored results. Changed lines, unknown analyzer versions and unmatched
scaffold lines remain unscored. Compare expands a selection to its sections and
analyzes corresponding scaffold sections so rhyme partners have profiles.

**Existing deployments:** use the incremental authentication migration linked in
[authentication.md](authentication.md), which installs ownership, RLS, profile
creation, and the revised RPCs atomically. Do not apply the RPC file alone to an
old shared-workspace schema. The complete `docs/supabase-schema.sql` includes these
changes for a fresh install. If a draft or scaffold changes during analysis, its
commit returns 409; rerun analysis on the latest text.

Analysis accepts up to 500 lyric lines and 4,000 words per draft, 150 words / 2,000 characters
and 256 syllables per line. Requests beyond these limits return 422 without saving
submitted content or partial results. Limits bound rhyme and alignment work.

## Develop, test and deploy

```bash
npm --prefix frontend ci
cp .dev.vars.example .dev.vars
# Fill in SUPABASE_SECRET_KEY and SUPABASE_PUBLISHABLE_KEY privately in .dev.vars.
npm --prefix frontend run build
npm --prefix frontend run dev
```

Open http://localhost:5173. The dev command starts the Worker on port 8000 and
waits for it before starting Vite. Press Ctrl+C to stop both. To run just one
service from `frontend`, use `npm run dev:web` or `npm run dev:api`.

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
