// Keeping the bot healthy:
// - Backups: every night all data/*.json files are bundled into one compressed file and kept on
//   the server (last 14); once a week the bundle is also DMed to the owner (an off-server copy).
// - Alerts: the owner gets a DM when the bot crashed (didn't shut down cleanly) or keeps hitting
//   errors, e.g. the Claude API key stops working. Same problem: at most one DM every 6 hours.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { AttachmentBuilder } = require('discord.js');
const { loadJson, saveJson } = require('../storage');
const {
  DATA_DIR,
  OWNER_ID,
  BACKUP_HOUR_WIB,
  BACKUP_DM_WEEKDAY,
  BACKUPS_TO_KEEP,
  ALERT_COOLDOWN_MS,
} = require('../config');
const { getWibParts, getWibDateKey, discordTime } = require('../time');

const STATE_FILE = 'maintenance.json';
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const TICK_MS = 60 * 1000;
const HEARTBEAT_MS = 5 * 60 * 1000;

let client = null;
let state = loadJson(STATE_FILE, { lastBackupDate: null, cleanShutdown: true, lastHeartbeat: null });
const lastAlertAt = new Map(); // problem key -> timestamp

function saveState() {
  return saveJson(STATE_FILE, state).catch((error) => console.error('Error saving maintenance state:', error.message));
}

// ── Owner DMs ─────────────────────────────────────────────

async function dmOwner(payload) {
  if (!client) return false;
  try {
    const owner = await client.users.fetch(OWNER_ID);
    await owner.send(payload);
    return true;
  } catch (error) {
    console.error('Could not DM the owner:', error.message);
    return false;
  }
}

// Sends a problem alert, at most once per key every ALERT_COOLDOWN_MS
function reportProblem(key, text) {
  const now = Date.now();
  if (now - (lastAlertAt.get(key) ?? 0) < ALERT_COOLDOWN_MS) return;
  lastAlertAt.set(key, now);
  dmOwner({ content: `⚠️ **ChatVM butuh perhatian**\n${text}` });
}

// ── Backups ───────────────────────────────────────────────

// Data files in one gzip'd JSON: { createdAt, files: { "reminders.json": {...}, "guilds/<id>/activity.json": {...} } }
// (shared files in data/ plus every server's folder in data/guilds/)
function listDataFiles() {
  const names = fs.readdirSync(DATA_DIR).filter((name) => name.endsWith('.json'));
  const guildsDir = path.join(DATA_DIR, 'guilds');
  if (fs.existsSync(guildsDir)) {
    for (const guildId of fs.readdirSync(guildsDir).filter((d) => /^\d+$/.test(d))) {
      for (const name of fs.readdirSync(path.join(guildsDir, guildId)).filter((n) => n.endsWith('.json'))) {
        names.push(`guilds/${guildId}/${name}`);
      }
    }
  }
  return names;
}

function createBackup() {
  const files = {};
  for (const name of listDataFiles()) {
    try {
      files[name] = JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
    } catch (error) {
      console.error(`Backup: skipped ${name}:`, error.message);
    }
  }
  const buffer = zlib.gzipSync(JSON.stringify({ createdAt: new Date().toISOString(), files }));
  const fileName = `chatvm-backup-${getWibDateKey()}.json.gz`;

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  fs.writeFileSync(path.join(BACKUP_DIR, fileName), buffer);

  // Keep only the newest backups on the server
  const old = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith('chatvm-backup-')).sort().slice(0, -BACKUPS_TO_KEEP);
  for (const f of old) fs.unlinkSync(path.join(BACKUP_DIR, f));

  return { buffer, fileName, fileCount: Object.keys(files).length };
}

async function runNightlyBackup() {
  const todayKey = getWibDateKey();
  const now = getWibParts();
  if (state.lastBackupDate === todayKey || now.hour < BACKUP_HOUR_WIB) return;
  state.lastBackupDate = todayKey;
  await saveState();

  try {
    const backup = createBackup();
    console.log(`💾 Backup saved: ${backup.fileName} (${backup.fileCount} files, ${Math.round(backup.buffer.length / 1024)} KB)`);

    const weekday = new Date(Date.parse(`${todayKey}T12:00:00+07:00`)).getUTCDay();
    if (weekday === BACKUP_DM_WEEKDAY) {
      const sent = await dmOwner({
        content: `💾 **Backup mingguan ChatVM** (${backup.fileCount} file data). Simpan file ini; cara memulihkannya ada di README bagian *Backups*.`,
        files: [new AttachmentBuilder(backup.buffer, { name: backup.fileName })],
      });
      // e.g. the file grew past Discord's upload limit: say so instead of failing silently
      if (!sent) {
        await dmOwner({ content: `⚠️ Backup mingguan (${Math.round(backup.buffer.length / 1024)} KB) gagal dikirim lewat DM. File-nya tetap aman di server: \`data/backups/${backup.fileName}\`.` });
      }
    }
  } catch (error) {
    console.error('Backup failed:', error.message);
    reportProblem('backup', `Backup data gagal: \`${error.message}\``);
  }
}

// ── Crash detection ───────────────────────────────────────

function heartbeat() {
  state.lastHeartbeat = Date.now();
  saveState();
}

// Called from the SIGTERM/SIGINT handler: this stop was on purpose (deploy, update, reboot)
function markCleanShutdown() {
  state.cleanShutdown = true;
  state.lastHeartbeat = Date.now();
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, STATE_FILE), JSON.stringify(state, null, 2));
  } catch (error) {
    console.error('Error saving shutdown state:', error.message);
  }
}

async function startMaintenance(discordClient) {
  client = discordClient;

  // The previous run didn't stop cleanly -> it crashed or the server lost power
  if (state.cleanShutdown === false && state.lastHeartbeat) {
    dmOwner({
      content: `⚠️ **ChatVM sempat mati tidak normal** (terakhir terlihat hidup ${discordTime(state.lastHeartbeat, 'R')}). `
        + 'Sekarang sudah menyala lagi otomatis. Kalau ini sering terjadi, minta Claude cek log server.',
    });
  }
  state.cleanShutdown = false;
  heartbeat();

  setInterval(heartbeat, HEARTBEAT_MS);
  setInterval(() => runNightlyBackup().catch(console.error), TICK_MS);
  runNightlyBackup().catch(console.error);
}

module.exports = { startMaintenance, markCleanShutdown, reportProblem, dmOwner, createBackup };
