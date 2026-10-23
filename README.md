# LyriSketch

A distraction-free lyric workspace that checks whether new lyrics structurally fit an
original scaffold: syllables, stress, meter, parts of speech and rhyme. It doesn't judge
whether the lyrics are good. That's the songwriter's job.

## Run it

The hosted version uses a TypeScript Cloudflare Worker and Supabase's Data API.
See [docs/cloudflare.md](docs/cloudflare.md) for database setup, local development,
tests and deployment. All analysis tools run in the Worker; no Python server is needed for the hosted version.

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

- **Analyze** (Tools panel or ⌘↵): runs on the current line, its section, or the whole song.
  Nothing runs while you type.
- **Compare to scaffold**: on any non-scaffold draft, scores each line against the matching
  scaffold line. Hover a line to see green / yellow / red feedback; the Line inspector explains why.
- **Rhyme chips**: the letters after each line. Click one to change its group or rhyme type.
- **Drafts and revisions**: the bottom strip. The ⋯ menu sets the scaffold. The slider scrubs
  autosaved revisions.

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
