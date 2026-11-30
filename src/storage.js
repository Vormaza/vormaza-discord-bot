// Tiny JSON file storage (no database server needed).
// Server-specific data lives in data/guilds/<guildId>/ so servers never share stats, scores, or memories.
const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR, YOIGAN_GUILD_ID } = require('./config');

const GUILDS_DIR = 'guilds';

function loadJson(fileName, fallback) {
  const filePath = path.join(DATA_DIR, fileName);
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    console.error(`Error reading ${fileName}:`, error.message);
    // A broken file is moved aside (not overwritten by the next save), and the owner is told
    if (error instanceof SyntaxError) {
      const kept = `${filePath}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(filePath, kept);
      } catch { /* leave it */ }
      setImmediate(() => require('./features/maintenance').reportProblem(`corrupt-${fileName}`,
        `File data \`${fileName}\` rusak dan disimpan sebagai \`${path.basename(kept)}\`. Bot memakai data kosong untuk file itu; pulihkan dari backup kalau perlu.`));
    }
    return fallback;
  }
}

// Pending write per file, so two saves of the same file never race on its temp file
const writeQueues = new Map();

let tempCounter = 0;

async function writeAtomic(fileName, json) {
  const filePath = path.join(DATA_DIR, fileName);
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  // Unique temp name: even two writers of one file (or two bot processes during a restart) never share it
  const tempPath = `${filePath}.${process.pid}.${++tempCounter}.tmp`;
  try {
    await fs.promises.writeFile(tempPath, json);
    await fs.promises.rename(tempPath, filePath);
  } catch (error) {
    await fs.promises.unlink(tempPath).catch(() => {}); // e.g. disk full: don't leave temp files behind
    throw error;
  }
}

// Write to a temp file first, then rename, so a crash never leaves a half-written file.
// Writes to the same file run one after another, in call order.
function saveJson(fileName, data) {
  const json = JSON.stringify(data, null, 2); // snapshot now, so the newest call writes the newest data
  const previous = writeQueues.get(fileName) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(() => writeAtomic(fileName, json));
  writeQueues.set(fileName, current);
  const cleanup = () => {
    if (writeQueues.get(fileName) === current) writeQueues.delete(fileName);
  };
  current.then(cleanup, cleanup);
  return current;
}

// Waits for every queued write (used on shutdown)
async function flushWrites() {
  await Promise.allSettled([...writeQueues.values()]);
}

// ── Per-server data ───────────────────────────────────────

const isGuildId = (id) => typeof id === 'string' && /^\d{15,25}$/.test(id);
const guildPath = (guildId, fileName) => path.join(GUILDS_DIR, guildId, fileName);

// One JSON file per server: store.get(guildId) returns that server's data (loaded on first use).
// `makeDefault` is called for each server, so servers never share an object.
function createGuildStore(fileName, makeDefault) {
  const cache = new Map();
  return {
    get(guildId) {
      if (!isGuildId(guildId)) throw new Error(`createGuildStore(${fileName}): invalid guild id ${guildId}`);
      if (!cache.has(guildId)) cache.set(guildId, loadJson(guildPath(guildId, fileName), makeDefault()));
      return cache.get(guildId);
    },
    // Replace a server's data object (e.g. after migrating its format)
    set(guildId, value) {
      cache.set(guildId, value);
    },
    save(guildId) {
      return saveJson(guildPath(guildId, fileName), this.get(guildId));
    },
    // Servers with data loaded in memory or saved on disk
    guildIds() {
      return [...new Set([...cache.keys(), ...listStoredGuildIds()])];
    },
  };
}

function listStoredGuildIds() {
  try {
    return fs.readdirSync(path.join(DATA_DIR, GUILDS_DIR)).filter(isGuildId);
  } catch {
    return [];
  }
}

// Before data was split per server, YoiGan's files sat directly in data/. Move them into
// data/guilds/<YoiGan>/ once (only if the server folder doesn't have that file yet).
// (events.json, giveaways.json, and reminders.json stay shared: every entry is tagged with its server.)
const LEGACY_YOIGAN_FILES = [
  'activity.json', 'achievements.json', 'afk.json', 'celebrations.json', 'chat-starter.json', 'confessions.json',
  'free-games.json', 'holidays.json', 'mabar.json', 'minigames.json', 'monthly-report.json', 'streaks.json',
  'suggestions.json', 'wishlist.json', 'wrapped.json',
];

function migrateLegacyFiles() {
  for (const fileName of LEGACY_YOIGAN_FILES) {
    const from = path.join(DATA_DIR, fileName);
    const to = path.join(DATA_DIR, guildPath(YOIGAN_GUILD_ID, fileName));
    try {
      if (!fs.existsSync(from) || fs.existsSync(to)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
      console.log(`📦 Moved ${fileName} into YoiGan's data folder`);
    } catch (error) {
      console.error(`Migration of ${fileName} failed:`, error.message);
    }
  }
}
migrateLegacyFiles();

module.exports = { loadJson, saveJson, flushWrites, createGuildStore, listStoredGuildIds, guildPath, GUILDS_DIR, LEGACY_YOIGAN_FILES };
