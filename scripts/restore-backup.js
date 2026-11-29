#!/usr/bin/env node
// Restore the bot's data from a backup file made by the nightly backup.
// Usage (on the server, from the repo folder):
//   sudo systemctl stop chatvm
//   node scripts/restore-backup.js path/to/chatvm-backup-YYYY-MM-DD.json.gz
//   sudo systemctl start chatvm
// Current files are kept as *.before-restore next to the restored ones.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const backupPath = process.argv[2];
if (!backupPath) {
  console.error('Usage: node scripts/restore-backup.js <backup file .json.gz>');
  process.exit(1);
}

const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const { YOIGAN_GUILD_ID } = require('../src/config');
const { LEGACY_YOIGAN_FILES } = require('../src/storage');
const backup = JSON.parse(zlib.gunzipSync(fs.readFileSync(backupPath)).toString('utf8'));
fs.mkdirSync(dataDir, { recursive: true });

// "activity.json" (old backups) or "guilds/<serverId>/activity.json"
const SAFE_NAME = /^(?:guilds\/\d{15,25}\/)?[a-z0-9-]+\.json$/;

for (const [name, content] of Object.entries(backup.files)) {
  if (!SAFE_NAME.test(name)) {
    console.warn(`Skipped suspicious file name: ${name}`);
    continue;
  }
  // Backups from before data was split per server: YoiGan's files go into YoiGan's folder
  const relative = LEGACY_YOIGAN_FILES.includes(name) ? `guilds/${YOIGAN_GUILD_ID}/${name}` : name;
  const target = path.join(dataDir, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) fs.copyFileSync(target, `${target}.before-restore`);
  fs.writeFileSync(target, JSON.stringify(content, null, 2));
  console.log(`Restored ${relative}`);
}
console.log(`Done. Backup from ${backup.createdAt} restored to ${dataDir}`);
