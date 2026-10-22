#!/usr/bin/env python3
"""Run the prompt tester against the Unsloth HTTP API."""

import sys

from run import main

if __name__ == "__main__":
    sys.exit(main(["--thinking", "on", "--max-tokens", "16000", *sys.argv[1:]]))
