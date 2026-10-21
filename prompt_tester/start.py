"""Run the prompt tester through this Mac's spark SSH alias."""

import sys

from run import main

if __name__ == "__main__":
    sys.exit(
        main(["--ssh-host", "spark", "--thinking", "on", "--max-tokens", "16000", *sys.argv[1:]])
    )
