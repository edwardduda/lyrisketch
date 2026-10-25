# Critique

The customer-facing tool is simple: highlight lyrics, choose a songwriting focus,
optionally add a question, get a critique, and rate whether it helped. Dislikes
require a category and explanation; a better-answer example is optional. Saved
critiques remain in draft history, and requesting another critique produces a
separate sample of the same input. There are no dataset, JSONL, or download controls.

## Backend JSONL storage

The backend automatically writes JSONL for every request, provider outcome,
feedback change, and training-consent change. No user action is needed to save it.

- Private Supabase Storage bucket: **`critique-interactions`**.
- Interaction files: `<user-id>/<critique-id>/<event-id>.jsonl`.
- Consent files: `<user-id>/consent/<event-id>.jsonl`.
- Each file contains one newline-terminated JSON record. Concatenating files yields
  a valid JSONL dataset. Immutable event paths prevent simultaneous requests or
  feedback changes from overwriting one another.
- Result and feedback events contain a complete interaction snapshot: exact input,
  prompt/messages, provider/model, generation settings, routing pool/probability,
  raw provider response, visible response, timing/usage/finish reason, consent
  snapshot, and feedback history. Known credential values are redacted.
- Top-level fields: `schema_version`, `event_id`, `event_type`, `recorded_at`,
  `owner_id`, and `interaction`. The latest result/feedback snapshot for a critique
  is the useful analysis unit; do not treat every snapshot as a separate sample.

A database trigger commits the actual JSONL text into `songcraft.critique_log` in
the same transaction as each interaction event. The Worker uploads those bytes to
private object storage after writes, using `waitUntil` so users do not wait for file
transfers. A five-minute scheduled handler retries pending files. The durable log
survives upload failures; retrying never calls the model again. Uploaded records
are marked with `archived_at`. The uploader refuses a public bucket.

For operational checks, inspect the pending count in `songcraft.critique_log` and
the structured `critique_archive_pending` warning. A missing bucket or insufficient
storage credentials leaves JSONL safely queued in the database until corrected.
Each drain processes at most five files to bound Worker memory. No public download
endpoint or signed file URLs are generated.

Storage files are backend records, not automatically approved training examples.
Training consent defaults off; retain private app history separately from training
eligibility. A request snapshots consent and its withdrawal epoch. Training data
must require both submission consent and current consent at the same epoch.
Opting out increments the epoch, preventing old contributions from reappearing if
someone opts back in. Never train by blindly concatenating the entire private bucket.
The service-role-only `songcraft_critique` RPC's `export` action provides filtered
operator-side extraction (default filters must be supplied: `training: true`,
`outcome: completed`, `rating: rated`). It has no browser API route. Consent events
in JSONL also preserve the consent history for offline reconciliation.

Account deletion cascades database records; operators must separately purge that
account's object-storage prefix and any previously extracted datasets. There is
no automatic object-retention purge in this version. Draft deletion keeps existing
critique records with a null live draft reference and the original input snapshot.

## Setup and release

The deployed provider configuration uses `generation_mode: "immediate"` for all
providers: each request waits for its response in the Critique panel and uses
standard provider pricing. Batch mode below is optional. Its collector remains
enabled so previously submitted batches can still finish and appear in history.

### Batch generation (OpenAI and Anthropic)

Apply `supabase/migrations/20261023050811_critique_batch_generation.sql` after the
initial Critique migration. It replaces the critique RPC and adds a service-only
queue table/RPC. It preserves existing requests, consent and ratings. A readiness
check blocks submission before contacting a paid provider if this migration is missing.

Use `generation_mode: "batch"` for OpenAI and native Anthropic providers. Keep
`generation_mode: "immediate"` (the default) for Unsloth. Example provider entries:

```json
[
  {
    "id": "openai", "api": "openai", "generation_mode": "batch",
    "base_url": "https://api.openai.com/v1", "model": "gpt-6-luna",
    "secret_ref": "open_ai", "enabled": true,
    "parameters": {"max_completion_tokens": 4000, "reasoning_effort": "medium"}
  },
  {
    "id": "anthropic", "api": "anthropic", "generation_mode": "batch",
    "base_url": "https://api.anthropic.com/v1", "model": "claude-haiku-5-5",
    "secret_ref": "anthropic", "enabled": true,
    "parameters": {"max_tokens": 4000, "thinking": {"type": "adaptive"}, "output_config": {"effort": "medium"}}
  }
]
```

These APIs offer a 50% discount relative to standard processing; medium effort
can consume more tokens than no/low reasoning. Results may take up to 24 hours
and requests can expire. No synchronous fallback or automatic resubmission is used.
Each user action submits one single-sample provider batch, preserving the random
provider draw and an independent training record. There is no cross-user aggregation
or extra waiting period to fill a batch.

Submission returns HTTP 202 after the batch ID is durably attached. Input snapshots
and provider payloads are recorded before submission. Native submission responses,
final polling response, raw result line, normalized display text, usage, stop reason
and total elapsed time are retained in JSONL. Batch attachment writes a
`batch_submitted` JSONL event. Uncertain submissions are never silently regenerated.
If attachment cannot be persisted after retrying the same ID, the request becomes
interrupted when its initial short deadline expires; inspect provider history
before explicitly requesting another sample. Collection retries never run inference.

The existing five-minute Worker cron collects results even after users close the app.
History/detail reads also trigger collection for the authenticated owner's jobs,
which supports local development without cron. A two-minute database lease prevents
overlapping collectors from repeatedly polling the same job. Up to five jobs are
collected per run, with a cap of 20 outstanding requests per account. Queued samples
do not block additional samples. Missing provider keys or transient collection errors
leave the durable job available for a later collection attempt. Completed rows are
never overwritten by repeated collection. Results have a 25-hour recovery window.

For local scheduled testing:

```bash
curl http://localhost:8000/cdn-cgi/local/scheduled
```

Production needs the migration, provider variables/secrets, and a separately deployed
Worker. Local `.dev.vars` is never uploaded by deployment. References:
[OpenAI Batch](https://developers.openai.com/api/docs/guides/batch) and
[Anthropic Message Batches](https://platform.claude.com/docs/en/build-with-claude/batch-processing).

### Initial setup

1. Apply `supabase/migrations/20261022215427_critique_interactions.sql` after the
   existing email-auth migration. Fresh installations can use
   `docs/supabase-schema.sql`. Neither changes existing lyrics. Review database
   rollout separately from Worker deployment.
2. Create a **private** Supabase Storage bucket named `critique-interactions`.
   Do not grant `anon` or `authenticated` access. Allow `application/x-ndjson` and
   a file size of at least 10 MiB. The existing server secret performs uploads.
3. Retain the existing Supabase URL, publishable key, and server secret. Configure
   `CRITIQUE_PROVIDERS` as a JSON array, `CRITIQUE_CONFIG_VERSION` as a version
   string, and **encrypted secret** `CRITIQUE_KEYS` as a map of secret references
   to API keys. No keys belong in source control, browser settings, or `VITE_*` vars.
4. Verify a short request for each actual provider in staging, then feedback and
   the resulting private `.jsonl` files. Confirm each model's parameter support.
   Deploy the Worker separately; its configuration includes the retry schedule.

Example provider configuration (substitute real endpoint/model identifiers):

```json
[
  {
    "id": "hosted-a",
    "base_url": "https://api.provider-a.example/v1",
    "model": "configured-model-id",
    "secret_ref": "hosted_a",
    "enabled": true,
    "timeout_ms": 90000,
    "parameters": {"max_tokens": 1500, "temperature": 0.7}
  },
  {
    "id": "self-hosted",
    "base_url": "https://your-inference.example/v1",
    "model": "loaded-model-id",
    "secret_ref": "self_hosted",
    "enabled": true,
    "parameters": {
      "max_tokens": 1500,
      "temperature": 0.7,
      "chat_template_kwargs": {"enable_thinking": false}
    }
  }
]
```

`CRITIQUE_KEYS` maps `hosted_a` and `self_hosted` to their actual keys. A deliberately
keyless endpoint uses `secret_ref: null` and receives no Authorization header.
Missing referenced keys exclude that provider. URLs must be HTTPS without embedded
credentials, query strings, or fragments. A deployed Worker cannot use a laptop's
localhost/SSH-forwarded Unsloth address; supply a reachable protected endpoint.

Supported parameter names: `max_tokens`, `max_completion_tokens`, `temperature`,
`top_p`, `top_k`, `min_p`, `seed`, `presence_penalty`, `frequency_penalty`,
`repetition_penalty`, `stop`, `chat_template_kwargs`, `reasoning_effort`.
For Anthropic's native Messages API, set provider `api: "anthropic"` and use
`parameters: {"max_tokens": 4000, "thinking": {"type": "adaptive"}, "output_config": {"effort": "medium"}}`.
The Worker sends `x-api-key` and `anthropic-version`, separates system instructions,
and displays only text blocks. Thinking blocks remain in the private raw response.
Do not use `reasoning_effort` on Anthropic's compatibility endpoint: it is ignored.
For GPT-6 Luna medium reasoning, use
`parameters: {"max_completion_tokens": 4000, "reasoning_effort": "medium"}`.
Omit `temperature` and `top_p` with OpenAI reasoning enabled, and omit sampling
parameters for Haiku 5.5. Completion limits include reasoning; reaching a limit is
recorded as truncated and is never automatically retried at additional cost.
Only use parameters supported by the chosen model. The adapter always supplies
`stream: false`, `n: 1`, server-built messages and the configured model.
Timeout defaults to 90 seconds and can be configured from 1–120 seconds.

If the app reports an invalid provider configuration, check every provider: one
invalid entry disables the whole pool. In the Cloudflare dashboard, paste the raw
JSON array without surrounding shell quotes. In `wrangler.jsonc`, use an escaped
JSON string; the outer single quotes shown in `.dev.vars` examples belong only
to dotenv syntax. Anthropic batch entries require `api: "anthropic"`, and OpenAI
Chat Completions uses `reasoning_effort`, not a nested `reasoning` object.

Each enabled, configured provider has equal probability via Web Crypto rejection
sampling. One model is configured per provider. There is no automatic fallback or
inference retry. Preserve failure records to avoid hiding sampling bias. Requested
parameters are recorded, not asserted to have been honored by the provider.

## Application API and isolation

All customer endpoints require the existing confirmed bearer session:

| Endpoint | Behavior |
| --- | --- |
| `GET /api/critiques/config` | Availability/message and own consent; no provider details |
| `POST /api/critiques` | `{request_id, draft_id, text, focus, question, parent_id}` |
| `GET /api/critiques?draft_id=…&before=…` | Newest 50 private critiques; optional older-history cursor |
| `GET /api/critiques/:id` | Own visible response and latest feedback |
| `POST /api/critiques/:id/feedback` | `{event_id, rating, category, explanation, correction}` |
| `PUT /api/critiques/consent` | `{enabled: boolean}` |

The frontend and Worker share types/validation in `frontend/shared/critique.ts`.
Limits: 20,000 lyric characters; 2,000 question; 4,000 explanation; 10,000 correction.
The preview captures exact partial-line selections, including unsaved edits. It
clears on draft/account changes and is disabled during revision preview. Only the
selection, question and the Worker's scansion of that exact
selection (per-line stress, syllables, meter and end-rhyme group) accompany the
system prompt. Response rendering is plain
text, never executable model HTML.

Client-generated UUIDs make identical request/feedback retries idempotent. Reusing
an ID with changed input returns 409. One active generation is permitted per user.
The database stores the input/routing decision before generation; completion writes
may retry once without repeating inference. Pending requests past the configured
timeout plus 60 seconds appear as interrupted. A delayed successful completion can
still resolve them. Explicit new samples have new IDs and link to their predecessor.

Provider bodies are capped at 2 MiB. HTTP errors/timeouts/malformed output become
failed; empty visible output becomes empty; token-limit output becomes truncated.
Filtered and tool-call responses are failed. Missing metadata stays unknown.
Application logs omit lyrics, provider response bodies and credentials.

Private database tables have RLS enabled with no browser-role grants/policies.
Only the service role may call the SECURITY INVOKER critique/archive RPCs. The
Worker verifies sessions and the database independently checks confirmation and
ownership. Never grant these RPCs to `authenticated` or `anon`.

## Verification

From `frontend/` run `npm test`, `npm run check:worker`, `npm run lint`, and
`npm run build`. `npm run test:critique:browser` serves
`http://127.0.0.1:5174/e2e/critique.html` with the real Worker routes, an in-memory
Postgres database, and a fake AI provider. Backend JSONL files are written to a
new temporary directory printed by the server. No remote APIs are called.

Exercise selection → focus/question → critique → feedback; inspect the backend
files, reopen history, and switch drafts. Check phone and desktop layouts. The
fixture is outside the production entry point and not included in built assets.
Real development uses `npm run dev:api` and `npm run dev` with `.dev.vars`; the
legacy Python API does not implement Critique.
