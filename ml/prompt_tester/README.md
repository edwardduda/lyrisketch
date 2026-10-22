# Unsloth system prompt tester

Run this on your **Mac**, where the repo lives. Requests go over Tailscale to
`http://100.94.241.111:8888/v1`; generation happens on the remote Unsloth machine.
You do not need to copy the repo there or run this inside your SSH session.

Requires Python 3.12+. The tester needs no packages, so `python3` works; the
examples use `ml/.venv` so they stay isolated from the app's root environment.
Run the examples below from the repo root, `/Users/edwardduda/Desktop/songcraft`.

## Recommended run

```bash
ml/.venv/bin/python ml/prompt_tester/start.py
```

This launcher uses this Mac's existing `spark` SSH alias, opens a dedicated forward
on a free local port, and closes its SSH process when the test ends. It overrides
`UNSLOTH_BASE_URL`, so an old exported Tailscale URL or a stale VS Code forward
does not affect it. No separate tunnel terminal or port selection is needed.
Unsloth must still have **Settings → API → Keyless API access → Chat and inference**
enabled. If a stale token is exported, run `unset UNSLOTH_API_KEY`.

The launcher defaults to **thinking on** and a **16000-token** output limit. The
model/backend must support `chat_template_kwargs.enable_thinking`. This is useful
for lyric feedback: one saved thinking-enabled run consumed all 4096 tokens in
290 seconds without returning a visible answer. A larger limit alone can make
that wait longer. Thinking can be turned off when comparing prompts:

```bash
ml/.venv/bin/python ml/prompt_tester/start.py --thinking off --max-tokens 4096 --timeout 1800
```

All `run.py` options also work with `start.py`; later examples using `run.py` assume
you have configured a manual connection. For example, check the managed connection:

```bash
ml/.venv/bin/python ml/prompt_tester/start.py --list-models
```

The script prints a waiting message every 15 seconds during generation and reports
elapsed time plus visible-answer/reasoning character counts on completion.
These messages indicate an outstanding request; they are not live token progress.
Use `--progress-interval 0` to disable them. Sampling options remain server defaults
unless explicitly supplied; use `--seed` and the same model/settings for comparisons.

Live verification on October 21: two sequential requests to the loaded
`unsloth/Qwen3.8-27B-GGUF` with thinking off, temperature 0.7, seed 42, and a
1024-token cap each returned the same complete 2200-character answer in about
35 seconds, with no reasoning output. Both finished normally before the cap.
These are two diagnostic samples, not a guarantee of future latency.

## Manual connection

```bash
ml/.venv/bin/python ml/prompt_tester/run.py --list-models
```

The script connects without authentication by default, for a keyless Unsloth server.
It does not ask for a key. If you previously exported `UNSLOTH_API_KEY`, run
`unset UNSLOTH_API_KEY` to stop sending it.

Keyless access must also be enabled **on the Unsloth server**: in its UI, open
**Settings → API → Keyless API access**, enable **Chat and inference**, and confirm.
The tester's keyless mode does not change that server setting.

Unsloth's current private-LAN policy excludes Tailscale's `100.x` addresses.
If direct Tailscale access returns `401` even with keyless inference enabled, use
an SSH forward. In a separate terminal **on this Mac**, replace `YOUR_SSH_USER`
with the username you already use to SSH into the remote machine:

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18889:127.0.0.1:8888 YOUR_SSH_USER@100.94.241.111
```

Keep that terminal open. In your local repo terminal:

```bash
unset UNSLOTH_API_KEY
export UNSLOTH_BASE_URL=http://127.0.0.1:18889/v1
ml/.venv/bin/python ml/prompt_tester/run.py --list-models
ml/.venv/bin/python ml/prompt_tester/run.py
```

The forward carries requests over your existing SSH access, and Unsloth sees a
localhost connection. This requires the remote API to accept connections on
`127.0.0.1:8888` and keyless inference to be enabled. An active Unsloth public
Cloudflare tunnel/secure launch can still disable keyless access, including on
localhost; turn off that public exposure if using this keyless setup.

For this Mac's existing SSH configuration, `spark` is the alias for that remote
host. A dedicated forward on `18889` was verified with a live response of `OK`.
Port `18888` was already held by a VS Code forward that stalled. To recreate the
dedicated forward after it closes, run this in a separate local terminal:

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18889:127.0.0.1:8888 spark
```

References: [Unsloth keyless policy](https://github.com/unslothai/unsloth/blob/main/studio/backend/utils/keyless_api_access.py)
and [its allowed private-LAN ranges](https://github.com/unslothai/unsloth/blob/main/studio/backend/utils/lan_access_settings.py).

Then edit `prompts/system.txt` and `prompts/user.txt` in this folder and run:

```bash
ml/.venv/bin/python ml/prompt_tester/run.py
```

The script detects the model marked `loaded` in `/v1/models`. If there are multiple
loaded models or the server cannot identify one, pass the exact ID from the list.
Repo and quantized IDs for the same loaded GGUF are treated as aliases:

```bash
ml/.venv/bin/python ml/prompt_tester/run.py --model 'exact-model-id-from-list'
```

If you enable authentication later, create a key in **Unsloth → Settings → API**
and optionally set it in the same local shell:

```bash
read -rs 'UNSLOTH_API_KEY?Unsloth API key: '; echo
export UNSLOTH_API_KEY
```

That hidden-input command is for the Mac's default zsh shell. When
`UNSLOTH_API_KEY` is set, the script sends it as a Bearer token. Otherwise it omits
the Authorization header. The script does not read `.env` files or write your
authorization key to its output files.

## Compare system prompts

```bash
ml/.venv/bin/python ml/prompt_tester/run.py \
  --system ml/prompt_tester/prompts/system.txt \
  --system ml/prompt_tester/prompts/system_concise.txt \
  --user-file ml/prompt_tester/prompts/user.txt \
  --repeat 2
```

This sends four requests, sequentially: each system prompt twice against the same
user message. Repeat `--user-file` to test more inputs; every system prompt is
tested against every input. Each request contains only one system message and one
user message, without earlier conversation history. Files are sent as UTF-8 text
without templating or trimming their contents.

For a quick inline user message:

```bash
ml/.venv/bin/python ml/prompt_tester/run.py \
  --system ml/prompt_tester/prompts/system.txt \
  --user 'Give me three ways to make this image more concrete: a light inside the rain.'
```

## Inspect results

Each invocation creates a unique folder under `ml/prompt_tester/results/`:

```text
results/<UTC timestamp>-<unique suffix>/
  run.json           # endpoint, model, parameters, planned test count
  index.md           # comparison table linking to individual reports
  001/
    request.json     # exact request body, including prompt snapshots
    response.json    # complete API response, including usage/reasoning if returned
    response.txt     # visible assistant answer
    metadata.json    # source files, repetition, timing, finish reason, errors
    report.md        # readable answer, warnings, and separate reasoning if returned
```

The script prints each answer when its request completes. Requests use
`stream: false`; a long generation may be quiet for several minutes. Default socket
timeout is 600 seconds. Change it with `--timeout 1200` if needed.
The endpoint and model-discovery progress print immediately to stderr. Model
discovery has a separate 20-second timeout (`--discovery-timeout`), so a stalled
forward does not silently wait for the generation timeout.

Results are for manual comparison; the script does not judge quality. A
`finish_reason` of `length` or an empty visible answer is flagged as a warning.
Reasoning may consume the output budget before a visible answer appears; increase
`--max-tokens` or adjust the model's reasoning settings when appropriate.
An API error stops the batch and preserves completed results plus the failed
request and error. Requests are not automatically retried. After interruption or
timeout, check Unsloth's monitor before retrying: generation may continue remotely.

Generated results, `.env` files, and files named `*.local.*` are ignored by Git
inside this folder. Keep private prompts in names such as `system.local.txt`.
Saved results contain the complete prompt text and model responses.

## Generation settings

```bash
ml/.venv/bin/python ml/prompt_tester/run.py \
  --temperature 0.7 --top-p 0.9 --seed 42 --max-tokens 4096
```

Temperature, top-p, and seed are omitted unless supplied, preserving the server's
settings. Direct `run.py` keeps a 16000-token default and the server's thinking
setting; `start.py` uses 16000 tokens and thinking on. The output budget includes reasoning
when the backend counts it that way. At about 14 tokens/second, consuming 16000
tokens would take around 19 minutes, exceeding the default 600-second timeout.
A seed is best-effort and is
reused for every test; it does not guarantee identical outputs across runtimes.

For model-specific options, create a JSON file and pass `--extra-body path/to/file.json`.
For example, if your model/backend supports these llama-server parameters:

```json
{
  "top_k": 20,
  "min_p": 0.0,
  "chat_template_kwargs": {"enable_thinking": false}
}
```

Parameter support depends on your installed model and backend. Explicit CLI
sampling options take precedence over the JSON file. Model, messages, stream,
token limit, and number of completions cannot be overridden in that file.

Preview requests without an API key, network calls, or result files:

```bash
ml/.venv/bin/python ml/prompt_tester/run.py --dry-run
```

Override the endpoint with `--base-url` or `UNSLOTH_BASE_URL`; a URL without `/v1`
gets that suffix automatically. Set `UNSLOTH_MODEL` to choose a persistent model
default. File paths passed as flags are relative to your current directory; the
built-in sample prompts and default results directory are relative to the script.

## Connection troubleshooting

- `401` / `403`: the server still requires authentication. Check its keyless access
  setting and transport restrictions described above, or supply a valid key through
  `UNSLOTH_API_KEY`. Changing the local script cannot disable server authentication.
- Connection refused/timeout: verify Tailscale is connected on both machines and
  that the Unsloth API still uses port 8888. An SSH session alone does not forward
  that port. For direct access, the API must listen on its Tailscale address or
  `0.0.0.0`, rather than only `127.0.0.1`.
- If the API listens only on remote localhost, create a tunnel in a local terminal:
  `ssh -N -L 127.0.0.1:18889:127.0.0.1:8888 YOUR_SSH_USER@100.94.241.111`.
  Keep it open and run the tester with `--base-url http://127.0.0.1:18889/v1`.
- The client connects directly and ignores HTTP proxy environment variables.
- No loaded model: load one in Unsloth, then retry `--list-models`.

API reference: [Unsloth's API documentation](https://unsloth.ai/docs/basics/api).

## Local verification

```bash
ml/.venv/bin/python -m unittest discover -s ml/prompt_tester -p 'test_*.py' -v
```

These tests use a local mock HTTP server and never call your remote model.
