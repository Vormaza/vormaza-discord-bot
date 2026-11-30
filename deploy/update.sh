#!/usr/bin/env bash
# Pull the latest code from GitHub and restart the bot.
# Run on the server from the repo folder:  bash deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."

git fetch --quiet
# Keep yt-dlp current: YouTube changes often and old versions stop working
if command -v yt-dlp >/dev/null; then sudo yt-dlp -U >/dev/null 2>&1 || true; fi
old_lock=$(git rev-parse HEAD:package-lock.json)
new_lock=$(git rev-parse '@{u}:package-lock.json')

# Stop the bot before touching files: it loads some code lazily, and must never see half-updated code
# or a node_modules folder that npm is rebuilding. If anything below fails, start it again anyway.
trap 'sudo systemctl start chatvm' ERR
sudo systemctl stop chatvm
git merge --ff-only --quiet '@{u}'
if [ "$old_lock" != "$new_lock" ] || [ ! -d node_modules ]; then
  npm ci --omit=dev
fi
install_network_rules() {
  sudo mkdir -p /etc/systemd/system/chatvm.service.d
  if ! sudo cmp -s deploy/chatvm-network.conf /etc/systemd/system/chatvm.service.d/network.conf; then
    sudo cp deploy/chatvm-network.conf /etc/systemd/system/chatvm.service.d/network.conf
    sudo systemctl daemon-reload
  fi
}
install_network_rules
sudo systemctl start chatvm
trap - ERR
echo "==> Updated to $(git log -1 --format='%h %s')"
echo "==> Logs: journalctl -u chatvm -f"
