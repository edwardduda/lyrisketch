# LyriSketch

A distraction-free lyric workspace that checks whether new lyrics structurally fit an
original scaffold: syllables, stress, meter, parts of speech and rhyme. It doesn't judge
whether the lyrics are good. That's the songwriter's job.

## Run it

The hosted version uses a TypeScript Cloudflare Worker and Supabase's Data API.
See [docs/cloudflare.md](docs/cloudflare.md) for database setup, local development,
tests and deployment. The browser and iOS app calculate writing feedback locally in a background worker.

The hosted landing page is email/password login, with confirmed-email signup and
private account workspaces. See [authentication setup and migration](docs/authentication.md)
before deploying to an existing shared database. Supabase's default email sender
is retained for testing with project-team addresses.

## Legacy local analyzer

Requires [uv](https://docs.astral.sh/uv/) and Node 20+.
The Python/SQLite API remains available for local analysis and backend development.
The account-enabled web UI uses the Cloudflare Worker development setup linked above.

```bash
uv sync
uv run uvicorn api.main:app --port 8000 --reload
```

On first start the Python API seeds a SQLite database
(`backend/database/songcraft.db`) with the sample projects and the song "Another Tomorrow"
(Draft 1 is the scaffold, and Draft 2 is a rewrite to compare against it).

## Use it

- **Writing feedback** runs when a draft opens and about one second after typing stops. Settings controls syllable counts, rhyme letters and underlines. Only the open draft and its reference keep computed results in memory.
- **Inspect** (Tools or ⌘↵) shows line details and compares matching lines when a scaffold is available. If analysis fails twice, choose Retry in Inspect. Editing and autosave stay available.
- **Rhyme chips**: the letters after each line. Click one to change its group or rhyme type.
- **Find rhymes** (Tools → Rhymes): perfect and near rhymes for the last word of the current
  line, or any word you type. Click a suggestion to copy it, or **More ideas** for the next 20. Results come from the phonetic
  embedding model in `ml/phonetic-embeddings`. The web editor loads the [FP16 SIMD search engine](frontend/rhyme-model/README.md) in the background.
- **Drafts and revisions** live in the bottom strip. Use the slider below the tabs to preview earlier revisions of the active draft. Open the draft menu to set a scaffold, copy lyrics or export text. The song menu handles moving, renaming and deleting the song.

## Test

```bash
uv run pytest
```

```bash
npm --prefix frontend test
```

```bash
uv run python -m backend.eval.run_eval --verbose
```

See [docs/architecture.md](docs/architecture.md) for the design, scoring formulas and ML roadmap.

Cloud deployment and Supabase setup: [docs/cloudflare.md](docs/cloudflare.md).

### AI critique

Tools → Critique sends an exact highlighted excerpt to a randomly selected configured
provider, saves private history, and collects helpfulness feedback. See
[Critique setup and backend JSONL records](docs/critique.md).
