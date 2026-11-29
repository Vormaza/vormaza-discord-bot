// Free games alert: games that are free to keep on Epic, Steam, and GOG are posted in each server's general channel.
// Data from the GamerPower API (no AI, no Claude credits). Checked every 2 hours.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getGuildChannel, allGuildIds } = require('../guildSettings');
const { discordTime } = require('../time');
const { truncate } = require('../utils');

const API_URL = 'https://www.gamerpower.com/api/filter?platform=epic-games-store.steam.gog&type=game';
const USER_AGENT = 'DiscordGamePriceBot/1.0 (community Discord bot)';
const CHECK_MS = 2 * 60 * 60 * 1000;
const MAX_PER_POST = 5;
const FORGET_AFTER_MS = 90 * 24 * 60 * 60 * 1000; // drop old IDs from the "already posted" list

const STORE_STYLES = [
  { match: /epic/i, name: 'Epic Games Store', color: 0x2a2a2a },
  { match: /steam/i, name: 'Steam', color: 0x1b2838 },
  { match: /gog/i, name: 'GOG', color: 0x86328a },
];

const store = createGuildStore('free-games.json', () => ({ posted: {} }));

function save(guildId) {
  return store.save(guildId).catch((error) => console.error('Error saving free games:', error.message));
}

// "2026-12-03 23:59:00" (UTC) -> timestamp, or null for "N/A"
function parseEndDate(text) {
  const timestamp = Date.parse(`${String(text).replace(' ', 'T')}Z`);
  return Number.isNaN(timestamp) ? null : timestamp;
}

// "Bread and Fred (Epic Games) Giveaway" -> "Bread and Fred"
function cleanTitle(title) {
  return title
    .replace(/\s*\((?:epic games|steam|gog)\)\s*/i, ' ')
    .replace(/\s*(?:steam\s+)?(?:key\s+)?giveaway$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchFreeGames() {
  const response = await fetch(API_URL, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 201) return []; // GamerPower: no giveaways right now
  if (!response.ok) throw new Error(`HTTP ${response.status} from GamerPower`);
  const games = await response.json();
  const now = Date.now();
  return (Array.isArray(games) ? games : []).filter((game) => {
    const end = parseEndDate(game.end_date);
    return game.status === 'Active' && (!end || end > now);
  });
}

function buildEmbed(game) {
  const store = STORE_STYLES.find((s) => s.match.test(game.platforms)) ?? { name: game.platforms, color: 0x57f287 };
  const end = parseEndDate(game.end_date);
  const worth = game.worth && game.worth !== 'N/A' ? `~~${game.worth}~~ → **GRATIS**` : '**GRATIS**';

  return new EmbedBuilder()
    .setColor(store.color)
    .setTitle(`🎁 ${cleanTitle(game.title)}`)
    .setURL(game.open_giveaway_url)
    .setDescription(truncate(game.description ?? '', 300))
    .addFields(
      { name: 'Harga', value: worth, inline: true },
      { name: 'Toko', value: store.name, inline: true },
      { name: 'Berakhir', value: end ? discordTime(end, 'R') : 'Selama persediaan ada', inline: true },
    )
    .setImage(game.image)
    .setFooter({ text: 'Klaim sebelum waktunya habis, gamenya jadi milikmu selamanya • Data: GamerPower' });
}

async function checkFreeGames(client) {
  let games;
  try {
    games = await fetchFreeGames();
  } catch (error) {
    console.error('Free games check failed:', error.message);
    return;
  }

  for (const guildId of allGuildIds(client)) {
    const channel = getGuildChannel(client, guildId, 'generalChannelId');
    if (channel) await postFreeGames(guildId, channel, games);
  }
}

async function postFreeGames(guildId, channel, games) {
  const state = store.get(guildId);
  const fresh = games.filter((game) => !state.posted[game.id]).slice(0, MAX_PER_POST);
  const now = Date.now();
  for (const [id, postedAt] of Object.entries(state.posted)) {
    if (now - postedAt > FORGET_AFTER_MS) delete state.posted[id];
  }
  if (!fresh.length) {
    await save(guildId);
    return;
  }

  const buttons = new ActionRowBuilder().addComponents(
    fresh.map((game) => new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel(truncate(`Ambil ${cleanTitle(game.title)}`, 80))
      .setURL(game.open_giveaway_url)),
  );

  try {
    await channel.send({
      content: fresh.length > 1 ? `🎮 **Ada ${fresh.length} game gratis!**` : '🎮 **Ada game gratis!**',
      embeds: fresh.map(buildEmbed),
      components: [buttons],
      allowedMentions: { parse: [] },
    });
    for (const game of fresh) state.posted[game.id] = now;
    await save(guildId);
    console.log(`🎁 Posted ${fresh.length} free game(s) (${guildId}): ${fresh.map((g) => cleanTitle(g.title)).join(', ')}`);
  } catch (error) {
    console.error('Error posting free games:', error.message);
  }
}

function startFreeGames(client) {
  setInterval(() => checkFreeGames(client).catch(console.error), CHECK_MS);
  checkFreeGames(client).catch(console.error);
}

module.exports = { startFreeGames, fetchFreeGames, buildEmbed, cleanTitle };
