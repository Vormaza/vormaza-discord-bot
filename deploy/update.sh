#!/usr/bin/env bash
# Pull the latest code from GitHub and restart the bot.
# Run on the server from the repo folder:  bash deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."

git pull --ff-only
npm ci --omit=dev
sudo systemctl restart chatvm
echo "==> Updated to $(git log -1 --format='%h %s')"
echo "==> Logs: journalctl -u chatvm -f"
