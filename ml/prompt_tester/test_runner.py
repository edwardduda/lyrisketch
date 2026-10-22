"""Exercise the actual CLI/HTTP path without a remote model or API credentials."""

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import run


class RunnerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.requests = []
        cls.auth_headers = []
        cls.require_auth = True
        cls.mode = "ok"

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def respond(self, status, data):
                body = json.dumps(data).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                cls.auth_headers.append(self.headers.get("Authorization"))
                if cls.require_auth and self.headers.get("Authorization") != "Bearer test-key":
                    return self.respond(401, {"error": {"message": "Unauthorized"}})
                if self.path != "/v1/models":
                    return self.respond(404, {"error": "wrong path"})
                self.respond(
                    200,
                    {
                        "data": [
                            {"id": "available-model", "loaded": False},
                            {"id": "loaded-model", "loaded": True},
                        ]
                    },
                )

            def do_POST(self):
                cls.auth_headers.append(self.headers.get("Authorization"))
                if cls.require_auth and self.headers.get("Authorization") != "Bearer test-key":
                    return self.respond(401, {"error": {"message": "Unauthorized"}})
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                cls.requests.append(body)
                if cls.mode == "slow":
                    time.sleep(0.15)
                if self.path != "/v1/chat/completions":
                    return self.respond(404, {"error": "wrong path"})
                if cls.mode == "error":
                    return self.respond(503, {"error": {"message": "Model unavailable"}})
                if cls.mode == "malformed":
                    return self.respond(200, {"choices": []})
                self.respond(
                    200,
                    {
                        "choices": [
                            {
                                "message": {
                                    "content": "A useful answer.",
                                    "reasoning_content": "Reasoning.",
                                },
                                "finish_reason": "length" if cls.mode == "length" else "stop",
                            }
                        ],
                        "usage": {"prompt_tokens": 20, "completion_tokens": 10},
                    },
                )

        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.__class__.requests.clear()
        self.__class__.auth_headers.clear()
        self.__class__.require_auth = True
        self.__class__.mode = "ok"

    def cli(self, *args, key="test-key"):
        env = {k: v for k, v in os.environ.items() if not k.startswith("UNSLOTH_")}
        env["UNSLOTH_API_KEY"] = "" if key is None else key
        return subprocess.run(
            [
                sys.executable,
                str(run.ROOT / "run.py"),
                "--base-url",
                f"http://127.0.0.1:{self.server.server_port}",
                "--output-dir",
                str(self.root / "results"),
                *args,
            ],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )

    def test_matrix_snapshots_and_settings(self):
        system = self.root / "unicode.txt"
        system.write_text("  Exact lyrics: café ♫\n", encoding="utf-8")
        result = self.cli(
            "--system",
            str(system),
            "--system",
            str(run.ROOT / "prompts/system.txt"),
            "--user",
            "Same input",
            "--repeat",
            "2",
            "--seed",
            "42",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.requests), 4)
        for body in self.requests:
            self.assertEqual(body["model"], "loaded-model")
            self.assertEqual(body["seed"], 42)
            self.assertNotIn("temperature", body)
            self.assertEqual([m["role"] for m in body["messages"]], ["system", "user"])
            self.assertEqual(body["messages"][1]["content"], "Same input")
        self.assertEqual(self.requests[0]["messages"][0]["content"], system.read_text())
        run_dir = next((self.root / "results").iterdir())
        self.assertIn("Recorded 4 of 4", (run_dir / "index.md").read_text())
        self.assertEqual(json.loads((run_dir / "001/request.json").read_text()), self.requests[0])
        self.assertIn("Reasoning.", (run_dir / "001/report.md").read_text())
        for path in run_dir.rglob("*"):
            if path.is_file():
                self.assertNotIn("test-key", path.read_text())

    def test_auth_failure_and_dry_run(self):
        result = self.cli("--list-models", key="wrong")
        self.assertEqual(result.returncode, 1)
        self.assertIn("401", result.stderr)
        result = self.cli("--dry-run", key="")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["body"]["stream"], False)
        self.assertFalse((self.root / "results").exists())
        self.assertEqual(self.requests, [])

    def test_keyless_run_omits_authorization(self):
        self.__class__.require_auth = False
        result = self.cli(key=None)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.auth_headers, [None, None])

    def test_keyless_auth_error_remains_readable(self):
        result = self.cli("--list-models", key=None)
        self.assertEqual(result.returncode, 1)
        self.assertIn("UNSLOTH_API_KEY", result.stderr)
        self.assertIn("Unauthorized", result.stderr)
        self.assertNotIn("[REDACTED]", result.stderr)

    def test_explicit_thinking_control_and_waiting_status(self):
        self.__class__.mode = "slow"
        result = self.cli("--thinking", "off", "--progress-interval", "0.02")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.requests[0]["chat_template_kwargs"]["enable_thinking"])
        self.assertIn("Still waiting for generation", result.stderr)
        self.assertIn("Finished in", result.stdout)

    def test_loaded_model_aliases_share_one_quantization(self):
        entries = [
            {"id": "repo/model", "loaded": True, "quant": "Q8_K_P"},
            {"id": "repo/model:Q8_K_P", "loaded": True, "quant": "Q8_K_P"},
        ]
        self.assertEqual(run.choose_model(entries), "repo/model:Q8_K_P")
        entries.append({"id": "repo/model:Q4_K_P", "loaded": True, "quant": "Q4_K_P"})
        with self.assertRaises(run.APIError):
            run.choose_model(entries)

    def test_failure_saves_request_and_stops_batch(self):
        self.__class__.mode = "error"
        result = self.cli("--repeat", "2")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(len(self.requests), 1)
        run_dir = next((self.root / "results").iterdir())
        self.assertTrue((run_dir / "001/request.json").exists())
        self.assertIn("503", (run_dir / "001/report.md").read_text())
        self.assertIn("Recorded 1 of 2", (run_dir / "index.md").read_text())

    def test_truncation_warning_and_malformed_response_evidence(self):
        self.__class__.mode = "length"
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("truncated", result.stderr)
        self.__class__.mode = "malformed"
        result = self.cli()
        self.assertEqual(result.returncode, 1)
        snapshots = list((self.root / "results").glob("*/001/response.json"))
        self.assertTrue(any(json.loads(path.read_text()) == {"choices": []} for path in snapshots))

    def test_dotenv_loads_quoted_key_without_overriding(self):
        path = self.root / ".env"
        path.write_text("UNSLOTH_API_KEY='quoted-key'\nUNSLOTH_MODEL=from-file\n", encoding="utf-8")
        previous_key = os.environ.pop("UNSLOTH_API_KEY", None)
        previous_model = os.environ.get("UNSLOTH_MODEL")
        os.environ["UNSLOTH_MODEL"] = "already-set"
        self.addCleanup(self._restore_unsloth_env, previous_key, previous_model)
        run.load_dotenv(path)
        self.assertEqual(os.environ["UNSLOTH_API_KEY"], "quoted-key")
        self.assertEqual(os.environ["UNSLOTH_MODEL"], "already-set")

    def _restore_unsloth_env(self, key, model):
        if key is None:
            os.environ.pop("UNSLOTH_API_KEY", None)
        else:
            os.environ["UNSLOTH_API_KEY"] = key
        if model is None:
            os.environ.pop("UNSLOTH_MODEL", None)
        else:
            os.environ["UNSLOTH_MODEL"] = model

    def test_validation_blocks_invalid_requests_and_ambiguous_models(self):
        for args in [
            ("--repeat", "0"),
            ("--timeout", "nan"),
            ("--temperature", "nan"),
            ("--progress-interval", "-1"),
        ]:
            result = self.cli(*args)
            self.assertEqual(result.returncode, 1)
        extra = self.root / "extra.json"
        extra.write_text('{"messages": []}')
        self.assertEqual(self.cli("--extra-body", str(extra)).returncode, 1)
        with self.assertRaises(run.APIError):
            run.choose_model([{"id": "one"}, {"id": "two"}])
        self.assertEqual(self.requests, [])


if __name__ == "__main__":
    unittest.main()
