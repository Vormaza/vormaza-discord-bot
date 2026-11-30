// /wishlist: members save Steam games and get a DM when the Steam Indonesia price drops
// (any discount, or below their own target price). Prices are checked every 6 hours.
// Per server (data/guilds/<id>/wishlist.json). No AI except the typo correction shared with /harga.
const { EmbedBuilder, MessageFlags } = require('discord.js');
const { createGuildStore } = require('../storage');
const { truncate } = require('../utils');
const { searchSteam, isRelevant, correctTitle, rupiah } = require('./prices');

const DATA_FILE = 'wishlist.json';
const CHECK_MS = 6 * 60 * 60 * 1000;
const MAX_ITEMS = 15;
const BATCH_SIZE = 50; // app IDs per Steam request

// users: { userId: [{ appId, name, target (cents or null), addedAt, notifiedPrice }] }
const store = createGuildStore(DATA_FILE, () => ({ users: {} }));

function save(guildId) {
  return store.save(guildId).catch((error) => console.error('Error saving wishlist:', error.message));
}

// Steam Indonesia prices for many games: { appId: { final, initial, discount } | null }
async function fetchPrices(appIds) {
  const prices = {};
  for (let i = 0; i < appIds.length; i += BATCH_SIZE) {
    const batch = appIds.slice(i, i + BATCH_SIZE);
    const response = await fetch(
      `https://store.steampowered.com/api/appdetails?appids=${batch.join(',')}&cc=id&filters=price_overview`,
      { signal: AbortSignal.timeout(15000) },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status} from Steam`);
    const result = await response.json();
    for (const id of batch) {
      const price = result[id]?.success ? result[id].data?.price_overview : null;
      prices[id] = price ? { final: price.final, initial: price.initial, discount: price.discount_percent } : null;
    }
  }
  return prices;
}

// Finds a Steam game for the typed title (with typo correction like /harga)
async function findSteamGame(query) {
  const { pickGame } = require('./prices');
  let items = await searchSteam(query);
  if (!items.some((item) => isRelevant(item.name, query))) {
    const corrected = await correctTitle(query);
    if (corrected) {
      const retry = await searchSteam(corrected);
      if (retry.length) return pickGame(corrected, retry);
    }
  }
  return items.length ? pickGame(query, items) : null;
}

function describePrice(price) {
  if (!price) return 'gratis / belum dijual';
  return price.discount > 0 ? `${rupiah(price.final)} (diskon ${price.discount}%)` : rupiah(price.final);
}

async function handleAdd(interaction) {
  const list = store.get(interaction.guildId).users[interaction.user.id] ??= [];
  if (list.length >= MAX_ITEMS) {
    await interaction.reply({ content: `Wishlist-mu sudah penuh (${MAX_ITEMS} game). Hapus satu dulu pakai \`/wishlist hapus\`.`, flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const query = interaction.options.getString('game').trim();
  const targetRupiah = interaction.options.getInteger('target');
  const game = await findSteamGame(query);
  if (!game) {
    await interaction.editReply({ content: `Game **${query}** tidak ketemu di Steam. Wishlist cuma bisa untuk game yang dijual di Steam.`, allowedMentions: { parse: [] } });
    return;
  }
  if (list.some((item) => item.appId === game.id)) {
    await interaction.editReply(`**${game.name}** sudah ada di wishlist-mu.`);
    return;
  }

  const price = (await fetchPrices([game.id]).catch(() => ({})))[game.id] ?? null;
  list.push({ appId: game.id, name: game.name, target: targetRupiah ? targetRupiah * 100 : null, addedAt: Date.now(), notifiedPrice: price?.final ?? null });
  await save(interaction.guildId);

  const rule = targetRupiah
    ? `kalau harganya turun ke **${rupiah(targetRupiah * 100)}** atau lebih murah`
    : 'kalau sedang diskon';
  await interaction.editReply(
    `⭐ **${game.name}** masuk wishlist. Harga sekarang: ${describePrice(price)}.\n`
    + `Aku kirim DM ${rule}. Pastikan DM dari member server ini tidak kamu matikan ya.`,
  );
}

async function handleList(interaction) {
  const list = store.get(interaction.guildId).users[interaction.user.id] ?? [];
  if (!list.length) {
    await interaction.reply({ content: 'Wishlist-mu masih kosong. Tambah pakai `/wishlist tambah`.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const prices = await fetchPrices(list.map((item) => item.appId)).catch(() => ({}));
  const lines = list.map((item, i) => {
    const target = item.target ? ` • target ${rupiah(item.target)}` : '';
    return `**${i + 1}.** [${truncate(item.name, 60)}](https://store.steampowered.com/app/${item.appId}) — ${describePrice(prices[item.appId])}${target}`;
  });

  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle('⭐ Wishlist kamu')
    .setDescription(lines.join('\n'))
    .setFooter({ text: 'Harga Steam Indonesia • dicek tiap 6 jam • hapus pakai /wishlist hapus' });
  await interaction.editReply({ embeds: [embed] });
}

async function handleRemove(interaction) {
  const data = store.get(interaction.guildId);
  const list = data.users[interaction.user.id] ?? [];
  const index = interaction.options.getInteger('nomor') - 1;
  const [removed] = index >= 0 && index < list.length ? list.splice(index, 1) : [];
  if (!removed) {
    await interaction.reply({ content: 'Nomor itu tidak ada. Lihat nomornya di `/wishlist daftar`.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!list.length) delete data.users[interaction.user.id];
  await save(interaction.guildId);
  await interaction.reply({ content: `🗑️ **${removed.name}** dihapus dari wishlist.`, flags: MessageFlags.Ephemeral });
}

async function handleWishlist(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === 'tambah') return handleAdd(interaction);
  if (sub === 'daftar') return handleList(interaction);
  if (sub === 'hapus') return handleRemove(interaction);
  return undefined;
}

// Should this price trigger a DM? Only once per price: a further drop notifies again.
function shouldNotify(item, price) {
  if (!price) return false;
  const good = item.target ? price.final <= item.target : price.discount > 0;
  if (!good) return false;
  return item.notifiedPrice === null || price.final < item.notifiedPrice;
}

async function checkWishlists(client) {
  // Only servers the bot is still in
  const guildIds = store.guildIds().filter((g) => client.guilds.cache.has(g));
  const appIds = [...new Set(guildIds.flatMap((g) => Object.values(store.get(g).users).flat().map((item) => item.appId)))];
  if (!appIds.length) return;

  let prices;
  try {
    prices = await fetchPrices(appIds);
  } catch (error) {
    console.error('Wishlist price check failed:', error.message);
    return;
  }

  for (const guildId of guildIds) await notifyGuild(client, guildId, prices);
}

async function notifyGuild(client, guildId, prices) {
  const data = store.get(guildId);
  const serverName = client.guilds.cache.get(guildId)?.name ?? 'server';
  let changed = false;
  const guild = client.guilds.cache.get(guildId);
  for (const [userId, list] of Object.entries(data.users)) {
    // No more DMs once someone has left that server
    if (guild && !guild.members.cache.has(userId) && !(await guild.members.fetch(userId).catch(() => null))) continue;
    const deals = [];
    for (const item of list) {
      const price = prices[item.appId];
      if (shouldNotify(item, price)) {
        deals.push({ item, price });
        item.notifiedPrice = price.final;
        changed = true;
      } else if (price && item.notifiedPrice !== null && price.final > item.notifiedPrice) {
        // Back to a higher price: the next drop will notify again
        item.notifiedPrice = price.final;
        changed = true;
      }
    }
    if (!deals.length) continue;

    const lines = deals.map(({ item, price }) => (
      `**[${truncate(item.name, 60)}](https://store.steampowered.com/app/${item.appId})**: ${rupiah(price.final)}`
      + (price.discount > 0 ? ` ~~${rupiah(price.initial)}~~ (-${price.discount}%)` : '')
    ));
    const embed = new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle(deals.length > 1 ? '💸 Beberapa game di wishlist-mu lagi murah!' : '💸 Game di wishlist-mu lagi murah!')
      .setDescription(lines.join('\n'))
      .setFooter({ text: `Harga Steam Indonesia • dari wishlist-mu di ${serverName} (/wishlist)` });

    try {
      const user = await client.users.fetch(userId);
      await user.send({ embeds: [embed] });
    } catch (error) {
      console.error(`Wishlist DM to ${userId} failed:`, error.message);
    }
  }
  if (changed) await save(guildId);
}

function startWishlist(client) {
  setInterval(() => checkWishlists(client).catch(console.error), CHECK_MS);
  setTimeout(() => checkWishlists(client).catch(console.error), 60 * 1000);
}

// Games wishlisted in one server, most-wanted first: [{ appId, name, count }] (no member names)
function wishlistGames(guildId) {
  const games = new Map();
  for (const items of Object.values(store.get(guildId).users)) {
    for (const item of items) {
      const entry = games.get(item.appId) ?? { appId: item.appId, name: item.name, count: 0 };
      entry.count += 1;
      games.set(item.appId, entry);
    }
  }
  return [...games.values()].sort((a, b) => b.count - a.count);
}

module.exports = { handleWishlist, startWishlist, shouldNotify, fetchPrices, findSteamGame, wishlistGames };
