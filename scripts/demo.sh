#!/usr/bin/env bash
# OrbitEscrow one-command demo: ./scripts/demo.sh
# Creates a local venv, installs the official stellar-sdk, generates and
# Friendbot-funds two throwaway testnet accounts, and serves the demo.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -x .venv-demo/bin/python ]; then
  python3 -m venv .venv-demo
  .venv-demo/bin/pip install --quiet "stellar-sdk==17.0.2"
fi
exec .venv-demo/bin/python scripts/demo_server.py
