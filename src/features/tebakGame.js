// /tebakgame: guess the game from a Steam screenshot that starts heavily pixelated and gets clearer.
// Screenshots and names come straight from the Steam store (no AI). The game loop lives in games.js.
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { sniffImageType } = require('../images');
const GAMES = require('./screenshotGames');

const STEAM_API = 'https://store.steampowered.com/api/appdetails';
const DETAILS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const OUTPUT_WIDTH = 960;
const CROP = 0.8; // keep the middle 80%: drops most HUD text and logos at the edges
const RECENT_LIMIT = 40;
// Pixel blocks across the image for each stage; null = the full screenshot
const STAGE_BLOCKS = [8, 16, 32, 64, null];

const detailsCache = new Map(); // appId -> { at, details }
const recentByGuild = new Map(); // guildId -> [appId]

// "Sekiro™: Shadows Die Twice - GOTY Edition" → "Sekiro: Shadows Die Twice"
function cleanName(name) {
  return name
    .replace(/[™®©]/g, '')
    .replace(/[’`]/g, "'")
    .replace(/\s*[-—:]\s*(GOTY|Game of the Year|Complete|Definitive|Director's Cut|Remastered|Legacy|\d{4})( Edition)?\s*$/i, '')
    .replace(/\s+(Complete Edition|DIRECTOR'S CUT|Legacy|GOTY Edition)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Every way of writing the name that counts as correct
function acceptedNames(name, aliases) {
  const clean = cleanName(name);
  const withoutPrefix = clean.replace(/^(Tom Clancy's|Sid Meier's|Marvel's)\s+/i, '');
  const beforeSubtitle = withoutPrefix.split(/\s*(?::|\s-\s|\s—\s)\s*/)[0];
  return [...new Set([clean, withoutPrefix, beforeSubtitle, ...aliases].filter(Boolean))];
}

async function fetchDetails(appId) {
  const cached = detailsCache.get(appId);
  if (cached && Date.now() - cached.at < DETAILS_TTL_MS) return cached.details;
  const response = await fetch(`${STEAM_API}?appids=${appId}&l=english&cc=id`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (ChatVM community bot)' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Steam HTTP ${response.status}`);
  const entry = (await response.json())?.[appId];
  if (!entry?.success || !entry.data?.screenshots?.length) throw new Error(`No Steam data for ${appId}`);
  const { data } = entry;
  const details = {
    name: data.name,
    screenshots: data.screenshots.map((s) => s.path_full).filter(Boolean),
    year: data.release_date?.date?.match(/\d{4}/)?.[0] ?? null,
    genres: (data.genres ?? []).map((g) => g.description).slice(0, 3),
    developer: data.developers?.[0] ?? null,
  };
  detailsCache.set(appId, { at: Date.now(), details });
  return details;
}

async function downloadImage(url) {
  // Only Steam's own image servers
  if (!/^https:\/\/[a-z0-9.-]+\.(steamstatic|akamaihd)\.(com|net)\//i.test(url)) throw new Error('Unexpected screenshot host');
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Screenshot HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('Screenshot too large');
  if (!sniffImageType(buffer)) throw new Error('Screenshot is not an image');
  return buffer;
}

// The middle of the screenshot, scaled to the output width
async function croppedBase(buffer) {
  const image = await loadImage(buffer);
  const sw = Math.round(image.width * CROP);
  const sh = Math.round(image.height * CROP);
  const width = OUTPUT_WIDTH;
  const height = Math.round((sh / sw) * width);
  const canvas = createCanvas(width, height);
  canvas.getContext('2d').drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, 0, 0, width, height);
  return canvas;
}

// One stage as a JPEG: the base drawn at `blocks` pixels across, then blown up without smoothing
async function renderStage(base, blocks) {
  if (!blocks) return base.encode('jpeg', 85);
  const smallW = blocks;
  const smallH = Math.max(1, Math.round((base.height / base.width) * blocks));
  const small = createCanvas(smallW, smallH);
  small.getContext('2d').drawImage(base, 0, 0, smallW, smallH);
  const out = createCanvas(base.width, base.height);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, base.width, base.height);
  return out.encode('jpeg', 85);
}

const shuffle = (array) => {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

// A game not used recently in this server, with every stage already rendered
async function pickRound(guildId) {
  const recent = recentByGuild.get(guildId) ?? [];
  const candidates = shuffle(GAMES.filter(([appId]) => !recent.includes(appId)));
  let lastError = null;
  for (const [appId, aliases] of candidates.slice(0, 4)) {
    try {
      const details = await fetchDetails(appId);
      // The first screenshots are often title art with the logo: prefer later ones
      const shots = details.screenshots.length > 3 ? details.screenshots.slice(1) : details.screenshots;
      const base = await croppedBase(await downloadImage(shots[Math.floor(Math.random() * shots.length)]));
      const stages = [];
      for (const blocks of STAGE_BLOCKS) stages.push(await renderStage(base, blocks));
      recentByGuild.set(guildId, [...recent, appId].slice(-RECENT_LIMIT));
      return {
        appId,
        name: cleanName(details.name),
        accepted: acceptedNames(details.name, aliases),
        year: details.year,
        genres: details.genres,
        developer: details.developer,
        stages,
        storeUrl: `https://store.steampowered.com/app/${appId}/`,
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('No game available');
}

module.exports = { pickRound, cleanName, acceptedNames, renderStage, STAGE_BLOCKS };
