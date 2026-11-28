// /harga: cheapest current price for a PC game.
// Steam Indonesia price (Rupiah) from the Steam store, other stores (USD) from CheapShark.
// No AI involved, so it doesn't use Claude credits.
const { EmbedBuilder } = require('discord.js');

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

// Steam price for Indonesia, e.g. { text: "Rp 599 000", discount: 0 } or { free: true }
async function getSteamIndonesiaPrice(steamAppId) {
  try {
    const result = await fetchJson(`${STEAM_API}?appids=${steamAppId}&cc=id&filters=price_overview`);
    const entry = result[steamAppId];
    if (!entry?.success) return null;
    const price = entry.data?.price_overview;
    if (!price) return { free: true };
    return { text: price.final_formatted, discount: price.discount_percent };
  } catch {
    return null;
  }
}

const usd = (value) => `$${Number(value).toFixed(2)}`;
const rupiah = (cents) => `Rp ${(cents / 100).toLocaleString('id-ID')}`;

// Fallback for games CheapShark doesn't list (free-to-play, Steam-only): search the Steam store
async function replyFromSteamSearch(interaction, query) {
  let items = [];
  try {
    const result = await fetchJson(
      `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query)}&cc=id&l=english`,
    );
    items = (result.items ?? []).filter((item) => item.type === 'app');
  } catch (error) {
    console.error('Steam search failed:', error.message);
  }

  if (!items.length) {
    await interaction.editReply(`Game **${query}** tidak ditemukan. Coba tulis judulnya dalam bahasa Inggris atau lebih lengkap.`);
    return;
  }

  const [game, ...others] = items;
  let price = 'Gratis';
  if (game.price) {
    price = `**${rupiah(game.price.final)}**`;
    if (game.price.final < game.price.initial) {
      const discount = Math.round((1 - game.price.final / game.price.initial) * 100);
      price += ` (diskon ${discount}%, normal ${rupiah(game.price.initial)})`;
    }
  }

  const embed = new EmbedBuilder()
    .setColor(0x1b2838)
    .setTitle(`🎮 ${game.name}`)
    .setURL(`https://store.steampowered.com/app/${game.id}`)
    .setImage(game.tiny_image ?? null)
    .addFields({ name: '🇮🇩 Steam Indonesia', value: price })
    .setFooter({ text: 'Data: Steam' });

  if (others.length) {
    embed.addFields({
      name: '🔎 Bukan game ini?',
      value: `Mungkin maksudmu: ${others.slice(0, 4).map((g) => g.name).join(', ')}`,
    });
  }

  await interaction.editReply({ embeds: [embed] });
}

async function handleHarga(interaction) {
  const query = interaction.options.getString('game').trim();
  await interaction.deferReply();

  let results;
  try {
    results = await fetchJson(`${CHEAPSHARK_API}/games?title=${encodeURIComponent(query)}&limit=5`);
  } catch (error) {
    console.error('Price search failed:', error.message);
    await interaction.editReply('Gagal mengambil data harga, coba lagi nanti ya 🙏');
    return;
  }

  if (!results.length) {
    await replyFromSteamSearch(interaction, query);
    return;
  }

  const [best, ...others] = results;
  let details;
  let stores;
  try {
    [details, stores] = await Promise.all([
      fetchJson(`${CHEAPSHARK_API}/games?id=${best.gameID}`),
      getStoreNames(),
    ]);
  } catch (error) {
    console.error('Price details failed:', error.message);
    await interaction.editReply('Gagal mengambil data harga, coba lagi nanti ya 🙏');
    return;
  }

  const steamAppId = details.info.steamAppID;
  const steamPrice = steamAppId ? await getSteamIndonesiaPrice(steamAppId) : null;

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
    .setURL(steamAppId ? `https://store.steampowered.com/app/${steamAppId}` : `https://www.cheapshark.com/search#q:${encodeURIComponent(query)}`)
    .setImage(details.info.thumb?.replace('capsule_sm_120', 'capsule_231x87') ?? null)
    .setFooter({ text: 'Harga toko lain dalam USD (harga US) • Data: Steam & CheapShark' });

  if (steamPrice) {
    let value = steamPrice.free ? 'Gratis' : `**${steamPrice.text}**`;
    if (steamPrice.discount > 0) value += ` (diskon ${steamPrice.discount}%)`;
    embed.addFields({ name: '🇮🇩 Steam Indonesia', value });
  }
  if (deals.length) {
    embed.addFields({ name: '🛒 Harga termurah sekarang', value: deals.join('\n') });
  }
  if (details.cheapestPriceEver?.price) {
    embed.addFields({
      name: '📉 Termurah sepanjang masa',
      value: `${usd(details.cheapestPriceEver.price)} (<t:${details.cheapestPriceEver.date}:D>)`,
    });
  }
  if (others.length) {
    embed.addFields({
      name: '🔎 Bukan game ini?',
      value: `Mungkin maksudmu: ${others.map((g) => g.external).join(', ')}`,
    });
  }

  await interaction.editReply({ embeds: [embed] });
}

module.exports = { handleHarga };
