# Cloudflare backend and Supabase

The `lyrisketch` Worker serves the React build and the FastAPI API from the same
origin. Existing `/api` URLs continue to work. PostgreSQL connections use a
Cloudflare Hyperdrive binding named `HYPERDRIVE`; database credentials stay in
Hyperdrive and are never included in the frontend or this repository.

## Current capabilities

- Projects, songs, drafts, revisions, rhyme overrides and cached analysis use the
  existing API and SQLAlchemy code.
- `/api/health` checks the Worker and reports whether a database binding exists.
- `/api/ready` verifies a database connection and the application's schema.
- New analysis, comparison and pronunciation lookup return HTTP 503 with an explicit explanation.
  The Cloudflare dependency resolver rejected `spacy>=3.8.16` because no usable
  WebAssembly wheel exists. The pronunciation dictionary is also excluded from
  Worker startup to stay within memory limits. Scoring has not been replaced
  with a different model.
- Normal local development still installs spaCy, its model and Uvicorn into the
  existing `.venv` with `uv sync`. Pywrangler packages the core runtime dependencies
  and creates its own ignored build directories.

## Set up your Supabase database

Project: https://supabase.com/dashboard/project/gsqecjjzjmsqnjbhfgzw

1. Open the SQL editor and run [supabase-schema.sql](supabase-schema.sql).
   It creates six tables in a private `songcraft` schema, not the exposed `public`
   schema. Row Level Security is enabled as defense in depth. This does not move
   your local SQLite songs or insert the demo data.
2. In Cloudflare's dashboard, open **Storage & databases → Hyperdrive → Create**.
   Name the configuration `lyrisketch-supabase`.
3. In Supabase, click **Connect** and select **Session pooler**. Supply that host,
   port `5432`, database `postgres`, the displayed username (which includes the
   project reference), and database password directly to Hyperdrive's form.
   Use TLS to the origin and disable Hyperdrive query caching so autosaves and
   reads immediately agree. Do not paste the password into chat or source files.
4. Add the returned Hyperdrive configuration ID to `wrangler.jsonc`:

   ```json
   "hyperdrive": [{"binding": "HYPERDRIVE", "id": "YOUR_CONFIG_ID"}]
   ```

5. Redeploy and check `/api/ready`. It should return `{"ok":true}`. A successful
   `/api/health` response alone does not prove the database is connected.

The schema owner can access the tables through the server-side connection.
Supabase's frontend API keys are not database connection credentials and are not
needed for this deployment. The current app is a single shared workspace without
user accounts; protect the deployed site with Cloudflare Access before adding
private lyrics. Supabase login and per-user ownership are separate work.

## Build and deploy

```bash
uv sync --locked
npm --prefix frontend ci
npm --prefix frontend run build
uv run --no-sync pywrangler deploy
```

Cloudflare Builds uses the repository root, with:

- Build command: `npm --prefix frontend ci && npm --prefix frontend run build`
- Deploy command: `uv run --no-default-groups --group dev pywrangler deploy`

The deploy command excludes the local native dependencies. `pylock.toml` pins the
Worker's WebAssembly packages; `uv.lock` pins the normal project environment.

To regenerate the SQL for an empty hosted database after model changes:

```bash
uv run python -m scripts.export_postgres_schema > docs/supabase-schema.sql
```

The export is initial setup SQL, not an upgrade migration for existing tables.
