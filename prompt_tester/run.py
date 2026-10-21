#!/usr/bin/env python3
"""Compare system prompts against a remote Unsloth API; Python standard library only."""

import argparse
import itertools
import json
import math
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

ROOT = Path(__file__).resolve().parent
DEFAULT_URL = "http://100.94.241.111:8888/v1"


class APIError(Exception):
    """A request failed or the server returned an unexpected response."""


@contextmanager
def ssh_forward(host, remote_port):
    """Own one SSH process and a free local port for this invocation only."""
    if not host or host.startswith("-") or not 1 <= remote_port <= 65535:
        raise ValueError("Supply a valid --ssh-host and --ssh-port (1–65535)")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    print(f"Opening SSH forward through {host}…", file=sys.stderr, flush=True)
    with tempfile.TemporaryFile(mode="w+t") as log:
        process = subprocess.Popen(
            [
                "ssh",
                "-N",
                "-T",
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=8",
                "-o",
                "ExitOnForwardFailure=yes",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=2",
                "-o",
                "ControlPath=none",
                "-L",
                f"127.0.0.1:{port}:127.0.0.1:{remote_port}",
                host,
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=log,
        )
        try:
            deadline = time.monotonic() + 15
            while True:
                if process.poll() is not None or time.monotonic() >= deadline:
                    log.seek(0)
                    raise APIError(
                        f"SSH forward to {host} did not start. {log.read().strip()}\n"
                        f"Check that 'ssh {host}' works from this Mac."
                    )
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                        break
                except OSError:
                    time.sleep(0.1)
            yield f"http://127.0.0.1:{port}/v1"
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


@contextmanager
def waiting_progress(interval):
    stopped = threading.Event()
    started = time.monotonic()

    def report():
        while not stopped.wait(interval):
            print(
                f"Still waiting for generation ({time.monotonic() - started:.0f}s). "
                "The answer prints when the non-streaming request completes.",
                file=sys.stderr,
                flush=True,
            )

    thread = threading.Thread(target=report, daemon=True) if interval else None
    if thread:
        thread.start()
    try:
        yield
    finally:
        stopped.set()
        if thread:
            thread.join()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Client:
    def __init__(self, base_url, key, timeout):
        self.base_url = base_url
        self.key = key
        self.timeout = timeout
        # Connect directly to the Tailscale address; do not send keys via a proxy
        # or forward authorization headers to a redirected destination.
        self.opener = build_opener(ProxyHandler({}), NoRedirect())

    def request(self, endpoint, body=None, *, timeout=None):
        headers = {"Accept": "application/json"}
        if self.key:
            headers["Authorization"] = f"Bearer {self.key}"
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        request = Request(f"{self.base_url}/{endpoint}", data=data, headers=headers)
        try:
            with self.opener.open(
                request, timeout=self.timeout if timeout is None else timeout
            ) as response:
                raw = response.read()
        except HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:4000]
            if self.key:
                detail = detail.replace(self.key, "[REDACTED]")
            hint = ""
            if exc.code in (401, 403):
                hint = (
                    " The server requires authentication. Set UNSLOTH_API_KEY to a valid key, "
                    "or use 'python prompt_tester/start.py' for keyless access through SSH. "
                    "Keyless access must be enabled on the server; direct Tailscale access "
                    "can still be rejected by its transport policy."
                )
            raise APIError(f"HTTP {exc.code}.{hint}\n{detail}") from exc
        except (URLError, TimeoutError, OSError) as exc:
            raise APIError(
                f"Cannot complete request to {self.base_url}: {exc}. "
                "Check Tailscale, the server address/bind setting, and --timeout. "
                "A timed-out generation may still be running on the server."
            ) from exc
        try:
            result = json.loads(raw)
        except (ValueError, UnicodeError) as exc:
            raise APIError("Server returned invalid JSON; check the base URL.") from exc
        if not isinstance(result, dict) or "error" in result:
            raise APIError(f"Unexpected API response: {str(result)[:4000]}")
        return result


def normalize_url(value):
    value = value.rstrip("/")
    parsed = urlsplit(value)
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("--base-url must be an http(s) URL without credentials, query or fragment")
    return value if parsed.path.endswith("/v1") else value + "/v1"


def model_entries(response):
    entries = response.get("data")
    if not isinstance(entries, list) or not all(
        isinstance(item, dict) and isinstance(item.get("id"), str) for item in entries
    ):
        raise APIError("Expected a model list in GET /v1/models response['data'].")
    return entries


def choose_model(entries):
    loaded = [entry for entry in entries if entry.get("loaded") is True]
    if len(loaded) == 1:
        return loaded[0]["id"]
    # Unsloth may publish a resident GGUF twice: a repo ID and its quantized ID.
    identities = {
        (entry["id"].removesuffix(f":{entry['quant']}"), entry["quant"])
        for entry in loaded
        if isinstance(entry.get("quant"), str) and entry["quant"]
    }
    if loaded and len(identities) == 1 and all(entry.get("quant") for entry in loaded):
        base, quant = next(iter(identities))
        qualified = f"{base}:{quant}"
        return next((entry["id"] for entry in loaded if entry["id"] == qualified), loaded[0]["id"])
    # Older OpenAI-compatible servers list only their loaded model, without a flag.
    if len(entries) == 1 and entries[0].get("loaded") is not False:
        return entries[0]["id"]
    raise APIError(
        "Could not identify a single loaded model. Use --list-models, then pass "
        "--model with its exact ID (or load a model in Unsloth)."
    )


def read_prompt(path):
    text = path.read_text(encoding="utf-8")
    if not text.strip():
        raise ValueError(f"Prompt file is empty: {path}")
    return {"source": str(path.resolve()), "text": text}


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def response_parts(response):
    try:
        choice = response["choices"][0]
        message = choice["message"]
        content = message.get("content") or ""
        reasoning = message.get("reasoning_content") or message.get("reasoning") or ""
        if not isinstance(content, str) or not isinstance(reasoning, str):
            raise TypeError("Expected text content")
        return content, reasoning, choice.get("finish_reason")
    except (KeyError, IndexError, TypeError, AttributeError) as exc:
        raise APIError(
            "Response has no valid choices[0].message; see saved response.json."
        ) from exc


def write_report(folder, record, content="", reasoning=""):
    text = (
        f"# Prompt test {record['case']:03d}\n\n"
        f"- System: {record['system_source']}\n"
        f"- User: {record['user_source']}\n"
        f"- Repetition: {record['repetition']}\n"
        f"- Model: {record['model']}\n"
        f"- Status: {record['status']}\n"
        f"- Elapsed: {record['elapsed_seconds']:.2f}s\n"
        f"- Finish reason: {record.get('finish_reason')}\n\n"
    )
    if record.get("warning"):
        text += f"Warning: {record['warning']}\n\n"
    if record.get("error"):
        text += f"## Error\n\n{record['error']}\n\n"
    text += f"## Response\n\n{content}\n"
    if reasoning:
        text += f"\n## Reasoning returned by server\n\n{reasoning}\n"
    (folder / "report.md").write_text(text, encoding="utf-8")


def write_index(run_dir, records, planned):
    lines = [
        "# System prompt comparison",
        "",
        f"Recorded {len(records)} of {planned} planned tests. Each uses a fresh conversation.",
        "These are outputs for manual review; no quality score is assigned.",
        "",
        "| Test | System | User | Repeat | Status | Seconds | Finish |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for record in records:
        cells = [
            f"[{record['case']:03d}]({record['case']:03d}/report.md)",
            Path(record["system_source"]).name,
            Path(record["user_source"]).name,
            str(record["repetition"]),
            record["status"],
            f"{record['elapsed_seconds']:.2f}",
            str(record.get("finish_reason", "")),
        ]
        lines.append("| " + " | ".join(c.replace("|", "\\|") for c in cells) + " |")
    (run_dir / "index.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def parser():
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--base-url", default=os.getenv("UNSLOTH_BASE_URL", DEFAULT_URL))
    result.add_argument("--ssh-host", help="Open a temporary SSH forward using this host/alias")
    result.add_argument(
        "--ssh-port", type=int, default=8888, help="Remote API port (default: 8888)"
    )
    result.add_argument(
        "--model", default=os.getenv("UNSLOTH_MODEL"), help="Default: detect loaded model"
    )
    result.add_argument(
        "--list-models", action="store_true", help="Check connection and list model IDs"
    )
    result.add_argument(
        "--system", type=Path, action="append", help="System file; repeat to compare"
    )
    user = result.add_mutually_exclusive_group()
    user.add_argument("--user", help="Inline user message")
    user.add_argument(
        "--user-file", type=Path, action="append", help="User file; repeat for more cases"
    )
    result.add_argument("--repeat", type=int, default=1, help="Repetitions per system/user pair")
    result.add_argument("--temperature", type=float, help="Omitted by default: use server settings")
    result.add_argument("--top-p", type=float, help="Omitted by default: use server settings")
    result.add_argument(
        "--seed", type=int, help="Best-effort reproducibility; same seed for every case"
    )
    result.add_argument("--max-tokens", type=int, default=16000)
    result.add_argument(
        "--thinking",
        choices=("server", "on", "off"),
        default="server",
        help="Set chat_template_kwargs.enable_thinking, or preserve server settings",
    )
    result.add_argument(
        "--progress-interval",
        type=float,
        default=15,
        help="Print waiting status every N seconds; 0 disables it (default: 15)",
    )
    result.add_argument("--timeout", type=float, default=600, help="Socket timeout in seconds")
    result.add_argument(
        "--discovery-timeout",
        type=float,
        default=20,
        help="Model discovery socket timeout in seconds (default: 20)",
    )
    result.add_argument("--extra-body", type=Path, help="JSON object of extra API parameters")
    result.add_argument("--output-dir", type=Path, default=ROOT / "results")
    result.add_argument(
        "--dry-run", action="store_true", help="Print payloads without network or key"
    )
    return result


def prepare(args):
    if (
        args.repeat < 1
        or args.max_tokens < 1
        or not math.isfinite(args.timeout)
        or args.timeout <= 0
        or not math.isfinite(args.discovery_timeout)
        or args.discovery_timeout <= 0
    ):
        raise ValueError("--repeat, --max-tokens and both timeouts must be positive")
    if args.temperature is not None and not 0 <= args.temperature <= 2:
        raise ValueError("--temperature must be between 0 and 2")
    if args.top_p is not None and not 0 < args.top_p <= 1:
        raise ValueError("--top-p must be greater than 0 and at most 1")
    if not math.isfinite(args.progress_interval) or args.progress_interval < 0:
        raise ValueError("--progress-interval must be finite and non-negative")
    args.base_url = normalize_url(args.base_url)
    systems = [read_prompt(path) for path in args.system or [ROOT / "prompts/system.txt"]]
    if args.user is not None:
        if not args.user.strip():
            raise ValueError("--user must not be empty")
        users = [{"source": "inline-user", "text": args.user}]
    else:
        users = [read_prompt(path) for path in args.user_file or [ROOT / "prompts/user.txt"]]
    extra = json.loads(args.extra_body.read_text(encoding="utf-8")) if args.extra_body else {}
    if not isinstance(extra, dict):
        raise TypeError("--extra-body must contain a JSON object")
    reserved = {"model", "messages", "stream", "n", "max_tokens", "max_completion_tokens"}
    if reserved.intersection(extra):
        raise ValueError(f"--extra-body cannot override: {', '.join(sorted(reserved))}")
    params = {"max_tokens": args.max_tokens, **extra}
    if args.thinking != "server":
        template = params.get("chat_template_kwargs", {})
        if not isinstance(template, dict):
            raise TypeError("chat_template_kwargs must be a JSON object")
        params["chat_template_kwargs"] = {
            **template,
            "enable_thinking": args.thinking == "on",
        }
    for name in ("temperature", "top_p", "seed"):
        value = getattr(args, name)
        if value is not None:
            params[name] = value
    return systems, users, params


def run(args):
    # Validate local inputs before contacting the remote model.
    if args.list_models and args.dry_run:
        raise ValueError("--list-models needs the network; omit --dry-run")
    systems, users, params = prepare(args)
    client = None
    model = args.model or "<auto-detect loaded model>"
    if not args.dry_run:
        key = os.getenv("UNSLOTH_API_KEY", "").strip()
        client = Client(args.base_url, key, args.timeout)
        auth = "API key" if key else "keyless"
        if key in {"not-needed", "lm-studio", "ollama", "no-key-required"}:
            auth = "keyless compatibility token"
        print(
            f"API: {args.base_url} ({auth})",
            file=sys.stderr,
            flush=True,
        )
        if args.list_models or not args.model:
            timeout = min(args.timeout, args.discovery_timeout)
            print(
                f"Fetching model list (timeout {timeout:g}s)…",
                file=sys.stderr,
                flush=True,
            )
            entries = model_entries(client.request("models", timeout=timeout))
            if args.list_models:
                print(json.dumps(entries, indent=2, ensure_ascii=False))
                return 0
            model = choose_model(entries)

    planned = len(systems) * len(users) * args.repeat
    cases = itertools.product(systems, users, range(1, args.repeat + 1))
    if args.dry_run:
        preview_url = args.base_url + "/chat/completions"
        if args.ssh_host:
            preview_url = (
                f"SSH {args.ssh_host} -> http://127.0.0.1:{args.ssh_port}/v1/chat/completions"
            )
        for number, (system, user, repetition) in enumerate(cases, 1):
            print(
                json.dumps(
                    {
                        "case": number,
                        "repetition": repetition,
                        "url": preview_url,
                        "body": make_body(model, system, user, params),
                    },
                    indent=2,
                    ensure_ascii=False,
                )
            )
        return 0

    args.output_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ-")
    run_dir = Path(tempfile.mkdtemp(prefix=stamp, dir=args.output_dir)).resolve()
    write_json(
        run_dir / "run.json",
        {
            "started_at": datetime.now(UTC).isoformat(),
            "base_url": args.base_url,
            "model": model,
            "planned_tests": planned,
            "parameters": params,
        },
    )
    print(f"Model: {model}\nResults: {run_dir}\nTests: {planned}", flush=True)
    records = []
    write_index(run_dir, records, planned)
    for number, (system, user, repetition) in enumerate(cases, 1):
        folder = run_dir / f"{number:03d}"
        folder.mkdir()
        body = make_body(model, system, user, params)
        write_json(folder / "request.json", body)
        record = {
            "case": number,
            "system_source": system["source"],
            "user_source": user["source"],
            "repetition": repetition,
            "model": model,
            "status": "running",
        }
        write_json(folder / "metadata.json", record)
        print(
            f"[{number}/{planned}] {Path(system['source']).name}, "
            f"{Path(user['source']).name}, repeat {repetition} — waiting…",
            flush=True,
        )
        started = time.monotonic()
        content = reasoning = ""
        try:
            with waiting_progress(args.progress_interval):
                response = client.request("chat/completions", body)
            write_json(folder / "response.json", response)
            content, reasoning, finish = response_parts(response)
            record.update(status="ok", finish_reason=finish, usage=response.get("usage"))
            record.update(
                response_model=response.get("model"),
                answer_chars=len(content),
                reasoning_chars=len(reasoning),
            )
            warnings = []
            if finish == "length":
                warnings.append(
                    "Token limit reached; response may be truncated. Increase --max-tokens."
                )
            if not content.strip():
                warnings.append(
                    "No visible answer returned; inspect response.json and any reasoning."
                )
                if reasoning and finish == "length":
                    warnings.append(
                        "The output budget was consumed before a visible answer. "
                        "Try --thinking off on models that support it."
                    )
            if warnings:
                record.update(status="warning", warning=" ".join(warnings))
            (folder / "response.txt").write_text(content, encoding="utf-8")
            print(content or "[No visible answer]", flush=True)
            if warnings:
                print(record["warning"], file=sys.stderr)
        except (APIError, KeyboardInterrupt) as exc:
            record.update(status="error", error=str(exc) or "Interrupted by user")
            print(record["error"], file=sys.stderr)
        finally:
            record["elapsed_seconds"] = round(time.monotonic() - started, 3)
            write_json(folder / "metadata.json", record)
            write_report(folder, record, content, reasoning)
            records.append(record)
            write_index(run_dir, records, planned)
        print(
            f"Finished in {record['elapsed_seconds']:.1f}s; "
            f"answer {len(content)} chars, reasoning {len(reasoning)} chars.",
            flush=True,
        )
        if record["status"] == "error":
            print(f"Stopped; saved details: {folder / 'report.md'}", file=sys.stderr)
            return 1
    print(f"\nComparison: {run_dir / 'index.md'}")
    return 0


def make_body(model, system, user, params):
    return {
        **params,
        "model": model,
        "stream": False,
        "messages": [
            {"role": "system", "content": system["text"]},
            {"role": "user", "content": user["text"]},
        ],
    }


def main(argv=None):
    try:
        args = parser().parse_args(argv)
        if args.ssh_host and not args.dry_run:
            prepare(args)
            with ssh_forward(args.ssh_host, args.ssh_port) as base_url:
                args.base_url = base_url
                return run(args)
        return run(args)
    except (APIError, OSError, ValueError, TypeError, EOFError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nInterrupted.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
