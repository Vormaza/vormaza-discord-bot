#!/usr/bin/env bash
# One-time server setup for Ubuntu (e.g. Oracle Cloud Always Free).
# Run from the cloned repo:  bash deploy/setup.sh
# Installs Node.js 22, the bot's dependencies, and a systemd service that keeps it running.
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"

echo "==> Installing Node.js 22 and git"
sudo apt-get update -y
sudo apt-get install -y ca-certificates curl git
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
node --version

echo "==> Installing bot dependencies"
cd "$APP_DIR"
npm ci --omit=dev
mkdir -p data

echo "==> Installing systemd service"
sed -e "s|__USER__|$USER|" -e "s|__APP_DIR__|$APP_DIR|" deploy/chatvm.service \
  | sudo tee /etc/systemd/system/chatvm.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable chatvm

if [ -f .env ]; then
  sudo systemctl restart chatvm
  echo "==> ChatVM started. Logs: journalctl -u chatvm -f"
else
  echo "==> Almost done: create $APP_DIR/.env (see .env.example), then run: sudo systemctl start chatvm"
fi
