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

// Pending write per file, so two saves of the same file never race on its temp file
const writeQueues = new Map();

async function writeAtomic(fileName, json) {
  await fs.promises.mkdir(DATA_DIR, { recursive: true });
  const filePath = path.join(DATA_DIR, fileName);
  const tempPath = `${filePath}.tmp`;
  await fs.promises.writeFile(tempPath, json);
  await fs.promises.rename(tempPath, filePath);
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

module.exports = { loadJson, saveJson };
