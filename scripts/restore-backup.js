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
const backup = JSON.parse(zlib.gunzipSync(fs.readFileSync(backupPath)).toString('utf8'));
fs.mkdirSync(dataDir, { recursive: true });

for (const [name, content] of Object.entries(backup.files)) {
  if (path.basename(name) !== name || !name.endsWith('.json')) {
    console.warn(`Skipped suspicious file name: ${name}`);
    continue;
  }
  const target = path.join(dataDir, name);
  if (fs.existsSync(target)) fs.copyFileSync(target, `${target}.before-restore`);
  fs.writeFileSync(target, JSON.stringify(content, null, 2));
  console.log(`Restored ${name}`);
}
console.log(`Done. Backup from ${backup.createdAt} restored to ${dataDir}`);
