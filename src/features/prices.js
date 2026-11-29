// /harga: cheapest current price for a PC game.
// Steam Indonesia price (Rupiah) from the Steam store, other stores (USD) from CheapShark.
// If nothing matches (usually a typo), Claude corrects the title once and the search is retried.
const { EmbedBuilder } = require('discord.js');
const { generateJson, logApiError } = require('../ai');

const CHEAPSHARK_API = 'https://www.cheapshark.com/api/1.0';
const STEAM_API = 'https://store.steampowered.com/api/appdetails';
// CheapShark asks API clients to identify themselves
const USER_AGENT = 'DiscordGamePriceBot/1.0 (community Discord bot)';
const REQUEST_TIMEOUT_MS = 10 * 1000;
const MAX_DEALS = 5;
const STORE_CACHE_MS = 24 * 60 * 60 * 1000;

let storeNames = null;
let storeNamesLoadedAt = 0;

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`);
  return response.json();
}

async function getStoreNames() {
  if (!storeNames || Date.now() - storeNamesLoadedAt > STORE_CACHE_MS) {
    const stores = await fetchJson(`${CHEAPSHARK_API}/stores`);
    storeNames = Object.fromEntries(stores.map((s) => [s.storeID, s.storeName]));
    storeNamesLoadedAt = Date.now();
  }
  return storeNames;
}

// Steam price for Indonesia, e.g. { text: "Rp 599.000", discount: 0 } or { free: true }
async function getSteamIndonesiaPrice(steamAppId) {
  try {
    const result = await fetchJson(`${STEAM_API}?appids=${steamAppId}&cc=id&filters=price_overview`);
    const entry = result[steamAppId];
    if (!entry?.success) return null;
    const price = entry.data?.price_overview;
    if (!price) return { free: true };
    return { text: rupiah(price.final), discount: price.discount_percent };
  } catch {
    return null;
  }
}

// "Grand Theft Auto V" -> "grandtheftautov"
const squash = (text) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

// A title is a real match if it contains every word the user typed
// (stops "gta5" from matching "The Bogtavern")
function isRelevant(title, query) {
  const words = query.toLowerCase().split(/\s+/).map(squash).filter(Boolean);
  const target = squash(title);
  return words.length > 0 && words.every((w) => target.includes(w));
}

const usd = (value) => `$${Number(value).toFixed(2)}`;
const rupiah = (cents) => `Rp ${(cents / 100).toLocaleString('id-ID')}`;

function formatSteamSearchPrice(price) {
  if (!price) return 'Gratis';
  let text = `**${rupiah(price.final)}**`;
  if (price.final < price.initial) {
    const discount = Math.round((1 - price.final / price.initial) * 100);
    text += ` (diskon ${discount}%, normal ${rupiah(price.initial)})`;
  }
  return text;
}

// Steam store search, sorted by popularity (so "cyberpunk" finds Cyberpunk 2077 first)
async function searchSteam(query) {
  try {
    const result = await fetchJson(
      `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query)}&cc=id&l=english`,
    );
    return (result.items ?? []).filter((item) => item.type === 'app');
  } catch (error) {
    console.error('Steam search failed:', error.message);
    return [];
  }
}

// Builds the embed from a CheapShark game (prices from every store) plus the Steam Indonesia price
async function buildDealsEmbed(gameId, { steamPriceText, fallbackUrl }) {
  const [details, stores] = await Promise.all([
    fetchJson(`${CHEAPSHARK_API}/games?id=${gameId}`),
    getStoreNames(),
  ]);

  const steamAppId = details.info.steamAppID;
  let steamValue = steamPriceText;
  if (!steamValue && steamAppId) {
    const steamPrice = await getSteamIndonesiaPrice(steamAppId);
    if (steamPrice) {
      steamValue = steamPrice.free ? 'Gratis' : `**${steamPrice.text}**`;
      if (steamPrice.discount > 0) steamValue += ` (diskon ${steamPrice.discount}%)`;
    }
  }

  const deals = details.deals
    .sort((a, b) => Number(a.price) - Number(b.price))
    .slice(0, MAX_DEALS)
    .map((deal) => {
      const savings = Math.round(Number(deal.savings));
      const discount = savings > 0 ? ` (-${savings}%)` : '';
      const link = `https://www.cheapshark.com/redirect?dealID=${deal.dealID}`;
      return `**${usd(deal.price)}** di [${stores[deal.storeID] ?? 'Toko lain'}](${link})${discount}`;
    });

  const embed = new EmbedBuilder()
    .setColor(0x1b2838)
    .setTitle(`🎮 ${details.info.title}`)
    .setURL(steamAppId ? `https://store.steampowered.com/app/${steamAppId}` : fallbackUrl)
    .setImage(details.info.thumb?.replace('capsule_sm_120', 'capsule_231x87') ?? null)
    .setFooter({ text: 'Harga toko lain dalam USD (harga US) • Data: Steam & CheapShark' });

  if (steamValue) embed.addFields({ name: '🇮🇩 Steam Indonesia', value: steamValue });
  if (deals.length) embed.addFields({ name: '🛒 Harga termurah sekarang', value: deals.join('\n') });
  if (details.cheapestPriceEver?.price) {
    embed.addFields({
      name: '📉 Termurah sepanjang masa',
      value: `${usd(details.cheapestPriceEver.price)} (<t:${details.cheapestPriceEver.date}:D>)`,
    });
  }
  return embed;
}

function addAlternatives(embed, names) {
  if (!names.length) return;
  embed.addFields({ name: '🔎 Bukan game ini?', value: `Mungkin maksudmu: ${names.slice(0, 4).join(', ')}` });
}

// { embed, relevant } for a title, or null if no store knows it. Throws if CheapShark is unreachable.
// Steam first (popularity order, Rupiah price), then CheapShark for other stores;
// games that aren't on Steam fall back to a CheapShark title search.
// AI picks which search result the member meant (e.g. "elden ring" → the base game, not a DLC or
// soundtrack). Exact title matches skip the AI. Falls back to the first relevant result.
const PICK_SCHEMA = {
  type: 'object',
  properties: { index: { type: ['integer', 'null'] } },
  required: ['index'],
  additionalProperties: false,
};

async function pickGame(query, items) {
  const fallback = items.find((item) => isRelevant(item.name, query)) ?? items[0];
  if (items.length < 2 || squash(items[0].name) === squash(query)) return fallback;
  try {
    const { index } = await generateJson({
      system: 'A member typed a game name to check its price. From the numbered Steam search results, pick the game they most likely mean: prefer the main game over DLC, soundtracks, demos, or bundles unless they asked for those. If none fits, index = null.',
      content: `Typed: ${query}\n${items.map((item, i) => `${i}. ${item.name}`).join('\n')}`,
      schema: PICK_SCHEMA,
      maxTokens: 2048,
      effort: 'low',
    });
    return Number.isInteger(index) && items[index] ? items[index] : fallback;
  } catch (error) {
    logApiError('harga pick', error);
    return fallback;
  }
}

// One or two casual sentences: buy now or wait for a sale (from the price data in the embed)
async function buyAdvice(embed, serverName) {
  const data = embed.data ?? embed;
  const facts = [data.title, ...(data.fields ?? []).filter((f) => !/Bukan game ini/.test(f.name)).map((f) => `${f.name}: ${f.value}`)]
    .join('\n')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/<t:(\d+):\w>/g, (_, s) => new Date(Number(s) * 1000).toISOString().slice(0, 10));
  const line = await require('../aiWriter').writeLine({
    serverName,
    task: 'Dari data harga game ini, kasih saran beli dalam 1-2 kalimat: worth dibeli sekarang atau mending tunggu diskon. '
      + 'Bandingkan harga sekarang dengan harga termurah sepanjang masa kalau ada. Jangan mengarang angka.',
    facts: { data_harga: facts, hari_ini: new Date().toISOString().slice(0, 10) },
    maxChars: 220,
    fallback: () => '',
  });
  return line || null;
}

async function findGameEmbed(query) {
  const items = await searchSteam(query);
  if (items.length) {
    const game = await pickGame(query, items);
    const others = items.filter((item) => item !== game).map((item) => item.name);
    const steamPriceText = formatSteamSearchPrice(game.price);
    let embed = null;
    try {
      const listing = (await fetchJson(`${CHEAPSHARK_API}/games?steamAppID=${game.id}`))[0];
      if (listing) embed = await buildDealsEmbed(listing.gameID, { steamPriceText });
    } catch (error) {
      // Other stores are a bonus: still show the Steam price if CheapShark is down
      console.error('CheapShark lookup failed:', error.message);
    }
    if (!embed) {
      // Free-to-play or Steam-only: CheapShark doesn't list it
      embed = new EmbedBuilder()
        .setColor(0x1b2838)
        .setTitle(`🎮 ${game.name}`)
        .setURL(`https://store.steampowered.com/app/${game.id}`)
        .setImage(game.tiny_image ?? null)
        .addFields({ name: '🇮🇩 Steam Indonesia', value: steamPriceText })
        .setFooter({ text: 'Data: Steam' });
    }
    addAlternatives(embed, others);
    return { embed, relevant: isRelevant(game.name, query) };
  }

  const results = await fetchJson(`${CHEAPSHARK_API}/games?title=${encodeURIComponent(query)}&limit=5`);
  if (!results.length) return null;
  const best = results.find((r) => isRelevant(r.external, query)) ?? results[0];
  const embed = await buildDealsEmbed(best.gameID, {
    fallbackUrl: `https://www.cheapshark.com/search#q:${encodeURIComponent(query)}`,
  });
  addAlternatives(embed, results.filter((r) => r !== best).map((r) => r.external));
  return { embed, relevant: isRelevant(best.external, query) };
}

const CORRECT_TITLE_PROMPT = `The user typed a video game title to look up its price, but no store found it.
It may have typos, missing spaces, an abbreviation, or an Indonesian name. Return the game's official English title
as listed on Steam (without edition names unless the user typed one). If you can't tell which game it is, return null.`;

const CORRECT_TITLE_SCHEMA = {
  type: 'object',
  properties: { title: { type: ['string', 'null'] } },
  required: ['title'],
  additionalProperties: false,
};

async function correctTitle(query) {
  try {
    const { title } = await generateJson({
      system: CORRECT_TITLE_PROMPT,
      content: query,
      schema: CORRECT_TITLE_SCHEMA,
      maxTokens: 2048,
      effort: 'low',
    });
    const cleaned = title?.trim().slice(0, 100);
    return cleaned && cleaned.toLowerCase() !== query.toLowerCase() ? cleaned : null;
  } catch (error) {
    logApiError('harga title', error);
    return null;
  }
}

async function handleHarga(interaction) {
  const query = interaction.options.getString('game').trim();
  await interaction.deferReply();

  try {
    let found = await findGameEmbed(query);
    let content;
    // Nothing found, or only a loose match: maybe a typo or nickname ("gta5", "monsther hunter")
    // (the AI typo correction counts toward the member's AI limit; without it, plain search only)
    if (!found?.relevant && !require('../aiLimits').checkMemberAi(interaction.guildId, interaction.user.id)) {
      const corrected = await correctTitle(query);
      const retry = corrected ? await findGameEmbed(corrected) : null;
      if (retry && (retry.relevant || !found)) {
        found = retry;
        content = `🔎 Tidak ada yang cocok dengan **${query}**, ini hasil untuk **${corrected}**:`;
      }
    }

    const embed = found?.embed;
    if (!embed) {
      await interaction.editReply({ content: `Game **${query}** tidak ditemukan. Coba tulis judulnya dalam bahasa Inggris atau lebih lengkap.`, allowedMentions: { parse: [] } });
      return;
    }
    const advice = await buyAdvice(embed, interaction.guild?.name ?? 'Discord');
    if (advice) embed.addFields({ name: '💡 Saran', value: advice });
    await interaction.editReply({ content, embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    console.error('Price search failed:', error.message);
    await interaction.editReply('Gagal mengambil data harga, coba lagi nanti ya 🙏');
  }
}

module.exports = { handleHarga, findGameEmbed, correctTitle, searchSteam, isRelevant, rupiah, pickGame };
