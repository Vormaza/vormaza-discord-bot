// Song lyrics from LRCLIB (free, no key needed), for /musik lirik and the live karaoke view.
// Video titles like "Hindia - Evaluasi (Official Music Video)" are cleaned up first, and results are
// matched on title, artist, and length so the lyrics belong to the song that is actually playing.
const { EmbedBuilder } = require('discord.js');
const { truncate } = require('../utils');

const API_URL = 'https://lrclib.net/api/search';
const USER_AGENT = 'ChatVM community Discord bot';
const LYRICS_COLOR = 0x1db954;
const CACHE_MS = 6 * 60 * 60 * 1000;
const MAX_DESCRIPTION = 3900;

const cache = new Map(); // search URL -> { at, results }

// Words in brackets that are about the upload, not the song
const UPLOAD_WORDS = /official|video|lyric|lirik|letra|audio|visuali[sz]er|\bmv\b|\bm\/v\b|\bhd\b|\bhq\b|\b4k\b|remaster|explicit|clean|color coded|eng sub|sub indo/i;

// "Hindia - Evaluasi (Official Music Video)" -> "Hindia - Evaluasi"
function cleanTitle(title) {
  return String(title ?? '')
    .replace(/\s*[([{【][^)\]}】]*[)\]}】]/g, (part) => (UPLOAD_WORDS.test(part) || /feat|ft\./i.test(part) ? '' : part))
    .replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/i, '')
    .replace(/\s*[|｜•].*$/, '')
    .replace(/#\S+/g, '')
    .replace(/\s+(official\s+)?(music\s+)?(video|mv|m\/v|audio|lyrics?(\s+video)?)\s*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// Lowercase, no accents or punctuation, for comparing names
function normalize(text) {
  return String(text ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9Ѐ-ӿ぀-ヿ一-鿿가-힯]+/g, ' ').trim();
}

// Split a cleaned title into artist and song; the uploader stands in for the artist when there is no " - "
function splitTitle(clean, uploader) {
  const dash = clean.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash) return { artist: dash[1].trim(), song: dash[2].trim() };
  // K-pop style: NewJeans (뉴진스) 'Super Shy'
  const quoted = clean.match(/^(.+?)\s*['"‘“](.+?)['"’”]\s*$/);
  if (quoted) return { artist: quoted[1].replace(/\s*\([^)]*\)/g, '').trim(), song: quoted[2].trim() };
  const artist = String(uploader ?? '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$|\s*Official$/i, '').trim();
  return { artist: artist || null, song: clean };
}

async function fetchResults(params) {
  const url = `${API_URL}?${new URLSearchParams(params)}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.results;
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`LRCLIB ${response.status}`);
  const results = await response.json();
  if (cache.size > 300) cache.clear();
  cache.set(url, { at: Date.now(), results: Array.isArray(results) ? results : [] });
  return cache.get(url).results;
}

const hasLyrics = (result) => Boolean(result.syncedLyrics || result.plainLyrics || result.instrumental);

// How well a result fits the song: title must match, artist and length make it surer
function score(result, wanted) {
  const name = normalize(result.trackName);
  const song = normalize(wanted.song);
  if (!name || !song) return -1;
  let points;
  if (name === song) points = 4;
  else if (name.includes(song) || song.includes(name)) points = 2;
  else return -1;
  const artist = normalize(wanted.artist);
  const theirs = normalize(result.artistName);
  if (artist && theirs && (theirs.includes(artist) || artist.includes(theirs))) points += 2;
  if (wanted.duration && result.duration) {
    const off = Math.abs(wanted.duration - result.duration);
    if (off <= 3) points += 3;
    else if (off <= 10) points += 1;
    else if (off > 40) points -= 2;
  }
  if (result.syncedLyrics) points += 1;
  return points;
}

// Lyrics for a playing track ({ title, uploader, duration }); null when nothing fits well enough
async function findForTrack({ title, uploader, duration }) {
  const clean = cleanTitle(title);
  const wanted = { ...splitTitle(clean, uploader), duration };
  const searches = [];
  if (wanted.artist) searches.push({ track_name: wanted.song, artist_name: wanted.artist });
  searches.push({ q: wanted.artist && !clean.includes(' - ') ? `${wanted.artist} ${wanted.song}` : clean });

  const seen = new Map();
  for (const params of searches) {
    for (const result of await fetchResults(params)) {
      if (hasLyrics(result) && !seen.has(result.id)) seen.set(result.id, { result, points: score(result, wanted) });
    }
    const best = [...seen.values()].sort((a, b) => b.points - a.points)[0];
    if (best && best.points >= 6) return best.result; // good enough: skip the wider search
  }
  const best = [...seen.values()].sort((a, b) => b.points - a.points)[0];
  return best && best.points >= 4 ? best.result : null;
}

// Free search by the member ("judul" option): trust LRCLIB's own ranking
async function findByQuery(query) {
  const results = await fetchResults({ q: query.slice(0, 200) });
  return results.find(hasLyrics) ?? null;
}

// "[01:03.18] line" -> [{ at: 63180, text: 'line' }]
function parseSynced(text) {
  const lines = [];
  for (const raw of String(text ?? '').split('\n')) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const words = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const stamp of stamps) lines.push({ at: Math.round((Number(stamp[1]) * 60 + Number(stamp[2])) * 1000), text: words });
  }
  return lines.sort((a, b) => a.at - b.at);
}

function plainText(result) {
  if (result.plainLyrics) return result.plainLyrics.trim();
  return parseSynced(result.syncedLyrics).map((l) => l.text).join('\n').trim();
}

// Full lyrics, cut at a line break when they are longer than one embed holds
function lyricsEmbed(result) {
  const embed = new EmbedBuilder()
    .setColor(LYRICS_COLOR)
    .setAuthor({ name: truncate(result.artistName ?? '', 200) || 'Lirik' })
    .setTitle(`🎤 ${truncate(result.trackName ?? 'Lirik', 240)}`)
    .setFooter({ text: `Lirik dari LRCLIB${result.syncedLyrics ? ' • Ada mode karaoke' : ''}` });
  if (result.instrumental && !result.plainLyrics && !result.syncedLyrics) {
    return embed.setDescription('🎶 Lagu ini instrumental, tidak ada liriknya.');
  }
  let text = plainText(result);
  if (text.length > MAX_DESCRIPTION) {
    text = `${text.slice(0, text.lastIndexOf('\n', MAX_DESCRIPTION))}\n\n-# …lirik terpotong, kepanjangan untuk satu pesan Discord`;
  }
  return embed.setDescription(text || 'Liriknya kosong.');
}

// One frame of the karaoke view: the line being sung big, one line before and two after
function karaokeEmbed(result, lines, index, offsetMs) {
  const line = (i) => lines[i]?.text || '♪';
  const parts = [];
  if (index < 0) {
    parts.push('### 🎶 …', line(0), `-# ${line(1)}`);
  } else {
    if (index > 0) parts.push(`-# ${line(index - 1)}`);
    parts.push(`### ${line(index)}`);
    if (index + 1 < lines.length) parts.push(line(index + 1));
    if (index + 2 < lines.length) parts.push(`-# ${line(index + 2)}`);
  }
  const shift = offsetMs ? ` • geser ${offsetMs > 0 ? '+' : ''}${offsetMs / 1000} dtk` : '';
  return new EmbedBuilder()
    .setColor(LYRICS_COLOR)
    .setAuthor({ name: `🎤 Karaoke • ${truncate(result.artistName ?? '', 150)}` })
    .setTitle(truncate(result.trackName ?? 'Lirik', 250))
    .setDescription(parts.join('\n'))
    .setFooter({ text: `Ikut lagu otomatis${shift} • Lirik dari LRCLIB` });
}

function lineAt(lines, ms) {
  let index = -1;
  for (let i = 0; i < lines.length && lines[i].at <= ms; i++) index = i;
  return index;
}

const MIN_EDIT_GAP_MS = 1800; // stay well under Discord's edit rate limit
const LEAD_MS = 350; // show a line slightly early: the edit takes a moment to appear
const MAX_KARAOKE_MS = 20 * 60 * 1000;

// Keeps editing `message` to follow the song. getPosition() = ms played so far, isPlaying() = same song still on.
// Returns { stop, shift(ms) }.
function runKaraoke({ message, result, getPosition, isPlaying, components }) {
  const lines = parseSynced(result.syncedLyrics);
  const startedAt = Date.now();
  let offset = 0;
  let shown = -2;
  let lastEdit = 0;
  let timer = null;
  let stopped = false;

  const position = () => getPosition() + offset + LEAD_MS;

  async function finish() {
    await message.edit({
      embeds: [karaokeEmbed(result, lines, lines.length - 1, offset).setAuthor({ name: '🎤 Karaoke selesai' }).setDescription('-# Lagunya sudah selesai. Pakai `/musik lirik` lagi untuk lagu berikutnya.')],
      components: [],
    }).catch(() => {});
  }

  function stop(showEnd = true) {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    if (showEnd) finish();
  }

  async function tick() {
    if (stopped) return;
    if (!isPlaying() || Date.now() - startedAt > MAX_KARAOKE_MS) {
      stop();
      return;
    }
    const index = lineAt(lines, position());
    const sinceEdit = Date.now() - lastEdit;
    if (index !== shown && sinceEdit >= MIN_EDIT_GAP_MS) {
      shown = index;
      lastEdit = Date.now();
      const ok = await message.edit({ embeds: [karaokeEmbed(result, lines, index, offset)], components }).then(() => true).catch(() => false);
      if (!ok) {
        stop(false); // message deleted or no access
        return;
      }
    }
    if (stopped) return;
    const next = lines[lineAt(lines, position()) + 1];
    let wait = next ? next.at - position() : 4000;
    if (lineAt(lines, position()) !== shown) wait = MIN_EDIT_GAP_MS - (Date.now() - lastEdit);
    timer = setTimeout(tick, Math.min(Math.max(wait, 250), 4000));
  }

  tick();
  return {
    stop,
    shift(ms) {
      offset += ms;
      shown = -3; // redraw now so the footer shows the new shift
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(tick, 50);
      return offset;
    },
  };
}

module.exports = { cleanTitle, normalize, findForTrack, findByQuery, parseSynced, lyricsEmbed, karaokeEmbed, runKaraoke, lineAt };
