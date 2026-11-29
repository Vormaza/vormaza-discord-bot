// Weekly game news digest: collects articles from gaming news RSS feeds (and, if Reddit API keys are set,
// top posts from leak/rumor subreddits) through the week, then every Saturday 10:00 WIB Claude picks the
// most interesting ones and writes a casual Indonesian digest with source links.
// Posted in each server's news channel (/pengaturan; YoiGan falls back to #discussion).
const { EmbedBuilder, ChannelType } = require('discord.js');
const { loadJson, saveJson, createGuildStore } = require('../storage');
const { generateJson, logApiError } = require('../ai');
const { STYLE } = require('../aiWriter');
const { getGuildChannel, allGuildIds } = require('../guildSettings');
const { YOIGAN_GUILD_ID } = require('../config');
const { getWibParts, getWibDateKey, DAY_MS, HOUR_MS } = require('../time');
const { truncate } = require('../utils');

const FEEDS = [
  { name: 'IGN', url: 'https://feeds.feedburner.com/ign/news' },
  { name: 'GameSpot', url: 'https://www.gamespot.com/feeds/news/' },
  { name: 'PC Gamer', url: 'https://www.pcgamer.com/rss/' },
  { name: 'Eurogamer', url: 'https://www.eurogamer.net/feed' },
  { name: 'Rock Paper Shotgun', url: 'https://www.rockpapershotgun.com/feed' },
  { name: 'Polygon', url: 'https://www.polygon.com/feed/' },
  { name: 'Gamebrott', url: 'https://gamebrott.com/feed/' },
  { name: 'JagatPlay', url: 'https://jagatplay.com/feed/' },
  { name: 'Gamedaim', url: 'https://gamedaim.com/feed/' },
  // Often reports leaks and rumors; those go to the rumor section
  { name: 'VGC', url: 'https://www.videogameschronicle.com/feed/' },
];
// Leaks and rumors (need REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET in .env; skipped otherwise)
const SUBREDDITS = ['GamingLeaksAndRumours', 'LeaksAndRumors'];

const USER_AGENT = 'linux:chatvm-newsbot:v1.0 (community Discord bot)';
const COLLECT_MS = 4 * HOUR_MS;
const KEEP_MS = 8 * DAY_MS;
const POST_WEEKDAY = 6; // Saturday
const POST_HOUR_WIB = 10;
const TICK_MS = 5 * 60 * 1000;

// Collected articles (public info, shared by all servers): { items: [{ id, source, title, link, summary, at, kind }] }
let cache = loadJson('news-cache.json', { items: [] });
const postState = createGuildStore('game-news.json', () => ({ lastPostedWeek: null }));

// ── Collecting ────────────────────────────────────────────

const decode = (text) => String(text ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#0?39;|&#x27;|&apos;/g, "'").replace(/&#8217;|&#8216;/g, "'").replace(/&#8220;|&#8221;/g, '"')
  .replace(/&#8211;|&#8212;/g, '-').replace(/&nbsp;|&#160;/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const tag = (xml, name) => xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'))?.[1] ?? '';

// Minimal RSS/Atom parser: title, link, date, short description
function parseFeed(xml, source) {
  const blocks = xml.match(/<item[\s\S]*?<\/item>/gi) ?? xml.match(/<entry[\s\S]*?<\/entry>/gi) ?? [];
  return blocks.map((block) => {
    const link = decode(tag(block, 'link')) || block.match(/<link[^>]*href="([^"]+)"/i)?.[1] || '';
    const date = Date.parse(decode(tag(block, 'pubDate') || tag(block, 'updated') || tag(block, 'published')));
    return {
      id: link || decode(tag(block, 'guid')),
      source,
      title: truncate(decode(tag(block, 'title')), 200),
      link,
      summary: truncate(decode(tag(block, 'description') || tag(block, 'summary') || tag(block, 'content')), 300),
      at: Number.isNaN(date) ? Date.now() : date,
      kind: 'news',
    };
  }).filter((item) => item.title && /^https?:\/\//.test(item.link));
}

async function fetchText(url, headers = {}) {
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, ...headers }, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

// Reddit app-only OAuth token (client credentials), cached until it expires
let redditToken = null;
async function getRedditToken() {
  const id = process.env.REDDIT_CLIENT_ID;
  const secret = process.env.REDDIT_CLIENT_SECRET;
  if (!id || !secret) return null;
  if (redditToken && redditToken.expiresAt > Date.now() + 60000) return redditToken.value;
  const response = await fetch('https://www.reddit.com/api/v1/access_token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`Reddit token HTTP ${response.status}`);
  const data = await response.json();
  redditToken = { value: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return redditToken.value;
}

async function fetchSubreddit(name, token) {
  const response = await fetch(`https://oauth.reddit.com/r/${name}/top?t=week&limit=25&raw_json=1`, {
    headers: { Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  return (data?.data?.children ?? [])
    .map((child) => child.data)
    .filter((post) => !post.over_18 && !post.stickied)
    .map((post) => ({
      id: `reddit:${post.id}`,
      source: `r/${name}`,
      title: truncate(post.title, 200),
      link: `https://www.reddit.com${post.permalink}`,
      summary: truncate(`${post.link_flair_text ? `[${post.link_flair_text}] ` : ''}${post.selftext ?? ''}`, 300),
      at: (post.created_utc ?? Date.now() / 1000) * 1000,
      score: post.score,
      kind: 'rumor',
    }));
}

async function collect() {
  const fresh = [];
  for (const feed of FEEDS) {
    try {
      fresh.push(...parseFeed(await fetchText(feed.url), feed.name));
    } catch (error) {
      console.error(`News feed ${feed.name} failed:`, error.message);
    }
  }
  try {
    const token = await getRedditToken();
    if (token) {
      for (const name of SUBREDDITS) {
        try {
          fresh.push(...await fetchSubreddit(name, token));
        } catch (error) {
          console.error(`Subreddit ${name} failed:`, error.message);
        }
      }
    }
  } catch (error) {
    console.error('Reddit login failed:', error.message);
  }

  const now = Date.now();
  const byId = new Map(cache.items.map((item) => [item.id, item]));
  for (const item of fresh) byId.set(item.id, { ...byId.get(item.id), ...item });
  cache = { items: [...byId.values()].filter((item) => now - item.at < KEEP_MS) };
  await saveJson('news-cache.json', cache).catch(() => {});
}

// ── Weekly digest ─────────────────────────────────────────

const DIGEST_SCHEMA = {
  type: 'object',
  properties: {
    intro: { type: 'string' },
    news: {
      type: 'array',
      items: {
        type: 'object',
        properties: { index: { type: 'integer' }, headline: { type: 'string' }, summary: { type: 'string' } },
        required: ['index', 'headline', 'summary'],
        additionalProperties: false,
      },
    },
    rumors: {
      type: 'array',
      items: {
        type: 'object',
        properties: { index: { type: 'integer' }, headline: { type: 'string' }, summary: { type: 'string' } },
        required: ['index', 'headline', 'summary'],
        additionalProperties: false,
      },
    },
  },
  required: ['intro', 'news', 'rumors'],
  additionalProperties: false,
};

const DIGEST_PROMPT = `Kamu ChatVM, bot komunitas gaming Indonesia. Buat rangkuman berita game minggu ini untuk member Discord.
${STYLE}

TUGAS:
- Dari daftar artikel bernomor (kind "news"), pilih 6-8 berita paling penting atau paling menarik buat gamer Indonesia
  (rilis besar, update game populer, pengumuman, diskon/event besar, berita industri penting). Hindari duplikat topik yang sama dari beberapa sumber: pilih satu.
- Fokus ke GAME. Film/series hanya kalau itu adaptasi dari game (misalnya serial Persona, film Mario). Lewati berita film/TV lainnya.
- "rumors": maksimal 4 bocoran/rumor yang paling ramai dan menarik. Ambil dari kind "rumor" (Reddit) DAN dari artikel kind "news"
  yang isinya bocoran, rumor, laporan orang dalam, atau "reportedly" (bukan pengumuman resmi). Tulis jelas bahwa ini belum pasti.
  Artikel yang masuk "rumors" jangan dimasukkan juga ke "news", dan pengumuman resmi jangan dimasukkan ke "rumors".
- "headline": judul singkat Bahasa Indonesia. "summary": 1-2 kalimat santai. Jangan mengarang di luar isi artikel.
- "intro": 1 kalimat pembuka santai.
- JANGAN pilih atau sebut: link/cara download build bocoran, bajakan, torrent, crack; konten dewasa; spoiler cerita film/game (lewati yang isinya spoiler).
- "index" = nomor artikel di daftar.`;

function previousWeekItems() {
  const since = Date.now() - 7 * DAY_MS;
  return cache.items.filter((item) => item.at >= since);
}

async function buildDigest() {
  const items = previousWeekItems();
  const news = items.filter((i) => i.kind === 'news').sort((a, b) => b.at - a.at).slice(0, 120);
  const rumors = items.filter((i) => i.kind === 'rumor').sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 30);
  const list = [...news, ...rumors];
  if (news.length < 5) return null;

  const result = await generateJson({
    system: DIGEST_PROMPT,
    content: list.map((item, i) => `${i}. [${item.kind}] (${item.source}) ${item.title} — ${item.summary}`).join('\n'),
    schema: DIGEST_SCHEMA,
    maxTokens: 8192,
    effort: 'medium',
  });

  const line = (entry) => {
    const item = list[entry.index];
    return item ? `**${truncate(entry.headline, 120)}**\n${truncate(entry.summary, 300)} [${item.source}](${item.link})` : null;
  };
  const newsLines = (result.news ?? []).map(line).filter(Boolean);
  const newsIndexes = new Set((result.news ?? []).map((e) => e.index));
  const rumorEntries = (result.rumors ?? []).filter((e) => list[e.index] && !newsIndexes.has(e.index)).slice(0, 4);
  const rumorLines = rumorEntries.map(line).filter(Boolean);
  const rumorSources = [...new Set(rumorEntries.map((e) => (list[e.index].kind === 'rumor' ? 'Reddit' : list[e.index].source)))];
  if (!newsLines.length) return null;

  const embeds = [new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🗞️ Berita Game Minggu Ini')
    .setDescription(truncate(`${result.intro}\n\n${newsLines.join('\n\n')}`, 4000))
    .setFooter({ text: `Sumber: ${[...new Set(news.map((n) => n.source))].join(', ')}` })];
  if (rumorLines.length) {
    embeds.push(new EmbedBuilder()
      .setColor(0x9b59b6)
      .setTitle('🔮 Bocoran & Rumor (belum pasti)')
      .setDescription(truncate(rumorLines.join('\n\n'), 4000))
      .setFooter({ text: `Dari ${rumorSources.join(', ')}. Anggap sebagai rumor sampai ada pengumuman resmi.` }));
  }
  return embeds;
}

// The server's news channel; YoiGan falls back to #discussion
function newsChannel(client, guildId) {
  const configured = getGuildChannel(client, guildId, 'newsChannelId');
  if (configured || guildId !== YOIGAN_GUILD_ID) return configured;
  return client.guilds.cache.get(guildId)?.channels.cache
    .find((c) => c.type === ChannelType.GuildText && /discussion/i.test(c.name)) ?? null;
}

const failedTries = new Map(); // weekKey -> tries (stop retrying after a few)

async function checkDigest(client) {
  const now = getWibParts();
  const weekday = new Date(Date.now() + 7 * HOUR_MS).getUTCDay();
  if (weekday !== POST_WEEKDAY || now.hour < POST_HOUR_WIB) return;
  const weekKey = getWibDateKey();
  if ((failedTries.get(weekKey) ?? 0) >= 6) return;

  let digest;
  for (const guildId of allGuildIds(client)) {
    const state = postState.get(guildId);
    if (state.lastPostedWeek === weekKey) continue;
    const channel = newsChannel(client, guildId);
    if (!channel) continue;
    state.lastPostedWeek = weekKey;
    await postState.save(guildId).catch(() => {});
    try {
      digest ??= await buildDigest();
      if (!digest) return;
      await channel.send({ embeds: digest, allowedMentions: { parse: [] } });
      console.log(`🗞️  Game news digest posted (${guildId})`);
    } catch (error) {
      logApiError('game news', error);
      failedTries.set(weekKey, (failedTries.get(weekKey) ?? 0) + 1);
      state.lastPostedWeek = null; // try again on the next tick (a few times at most)
      await postState.save(guildId).catch(() => {});
      return;
    }
  }
}

function startGameNews(client) {
  collect().catch((error) => console.error('News collect failed:', error.message));
  setInterval(() => collect().catch((error) => console.error('News collect failed:', error.message)), COLLECT_MS);
  setInterval(() => checkDigest(client).catch(console.error), TICK_MS);
}

module.exports = { startGameNews, buildDigest, collect, parseFeed };
