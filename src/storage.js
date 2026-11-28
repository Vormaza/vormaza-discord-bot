// Tiny JSON file storage (no database server needed)
const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR } = require('./config');

function loadJson(fileName, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, fileName), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`Error reading ${fileName}:`, error.message);
    return fallback;
  }
}

// Write to a temp file first, then rename, so a crash never leaves a half-written file
async function saveJson(fileName, data) {
  await fs.promises.mkdir(DATA_DIR, { recursive: true });
  const filePath = path.join(DATA_DIR, fileName);
  const tempPath = `${filePath}.tmp`;
  await fs.promises.writeFile(tempPath, JSON.stringify(data, null, 2));
  await fs.promises.rename(tempPath, filePath);
}

module.exports = { loadJson, saveJson };
