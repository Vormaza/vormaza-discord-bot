#!/usr/bin/env bash
# Pull the latest code from GitHub and restart the bot.
# Run on the server from the repo folder:  bash deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."

git pull --ff-only
npm ci --omit=dev
# Keep yt-dlp current: YouTube changes often and old versions stop working
if command -v yt-dlp >/dev/null; then sudo yt-dlp -U >/dev/null 2>&1 || true; fi
install_network_rules() {
  sudo mkdir -p /etc/systemd/system/chatvm.service.d
  if ! sudo cmp -s deploy/chatvm-network.conf /etc/systemd/system/chatvm.service.d/network.conf; then
    sudo cp deploy/chatvm-network.conf /etc/systemd/system/chatvm.service.d/network.conf
    sudo systemctl daemon-reload
  fi
}
install_network_rules
sudo systemctl restart chatvm
echo "==> Updated to $(git log -1 --format='%h %s')"
echo "==> Logs: journalctl -u chatvm -f"
