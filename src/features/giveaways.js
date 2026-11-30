// /giveaway: admins start a giveaway, members join with a button, winners are drawn
// automatically when time is up. Saved to data/giveaways.json so it survives restarts.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const { loadJson, saveJson } = require('../storage');
const { getSetting } = require('../guildSettings');
const { takeId, releaseId } = require('../guildIds');
const { MINUTE_MS, DAY_MS, parseDuration, discordTime } = require('../time');
const { truncate } = require('../utils');

const DATA_FILE = 'giveaways.json';
const TICK_MS = 15 * 1000;
const COUNT_UPDATE_DELAY_MS = 5 * 1000; // batch participant-count edits
const KEEP_ENDED_MS = 7 * DAY_MS; // ended giveaways can be rerolled for a week
const MAX_DURATION_MS = 30 * DAY_MS;
const COLOR_ACTIVE = 0xeb459e;
const COLOR_ENDED = 0x99aab5;

const data = loadJson(DATA_FILE, { nextId: 1, items: [] });
const pendingCountUpdates = new Set();

function save() {
  return saveJson(DATA_FILE, data).catch((error) => {
    console.error('Error saving giveaways:', error.message);
  });
}

function findGiveaway(id, guildId) {
  return data.items.find((g) => g.id === id && (!guildId || g.guildId === guildId));
}

function buildEmbed(giveaway) {
  const lines = [`**Hadiah:** ${giveaway.prize}`];
  if (giveaway.description) lines.push(giveaway.description);
  lines.push('');

  if (giveaway.ended) {
    lines.push(giveaway.winnerIds.length
      ? `🏆 **Pemenang:** ${giveaway.winnerIds.map((id) => `<@${id}>`).join(', ')}`
      : '😢 Tidak ada pemenang (tidak ada peserta).');
    lines.push(`⏰ Berakhir ${discordTime(giveaway.endsAt, 'R')}`);
  } else {
    lines.push('Klik **Ikut 🎉** di bawah untuk ikut!');
    lines.push('');
    lines.push(`⏰ Berakhir ${discordTime(giveaway.endsAt, 'R')} (${discordTime(giveaway.endsAt, 'F')})`);
    lines.push(`🏆 Jumlah pemenang: **${giveaway.winnerCount}**`);
  }
  lines.push(`👥 Peserta: **${giveaway.participants.length}**`);
  lines.push(`🎁 Diadakan oleh <@${giveaway.hostId}>`);

  return new EmbedBuilder()
    .setColor(giveaway.ended ? COLOR_ENDED : COLOR_ACTIVE)
    .setTitle(giveaway.ended ? '🎉 GIVEAWAY SELESAI' : '🎉 GIVEAWAY')
    .setDescription(lines.join('\n'))
    .setFooter({ text: `Giveaway #${giveaway.id}` });
}

function buildButton(giveaway) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`giveaway:${giveaway.id}`)
      .setLabel(giveaway.ended ? 'Selesai' : 'Ikut 🎉')
      .setStyle(giveaway.ended ? ButtonStyle.Secondary : ButtonStyle.Success)
      .setDisabled(giveaway.ended),
  );
}

async function fetchGiveawayMessage(client, giveaway) {
  const channel = await client.channels.fetch(giveaway.channelId).catch(() => null);
  const message = await channel?.messages.fetch(giveaway.messageId).catch(() => null);
  return { channel, message };
}

async function refreshMessage(client, giveaway) {
  const { message } = await fetchGiveawayMessage(client, giveaway);
  await message?.edit({
    embeds: [buildEmbed(giveaway)],
    components: [buildButton(giveaway)],
    allowedMentions: { parse: [] },
  }).catch((error) => console.error(`Error updating giveaway #${giveaway.id}:`, error.message));
}

// Random winners from the participants who are still in the server
async function drawWinners(client, giveaway, count, exclude = []) {
  const guild = client.guilds.cache.get(giveaway.guildId);
  const pool = giveaway.participants
    .filter((id) => !exclude.includes(id))
    .map((id) => ({ id, sort: Math.random() }))
    .sort((a, b) => a.sort - b.sort)
    .map((p) => p.id);

  const winners = [];
  for (const id of pool) {
    if (winners.length >= count) break;
    const stillHere = await guild?.members.fetch(id).catch(() => null);
    if (stillHere) winners.push(id);
  }
  return winners;
}

async function endGiveaway(client, giveaway) {
  if (giveaway.ended) return;
  giveaway.ended = true;
  giveaway.endsAt = Math.min(giveaway.endsAt, Date.now());
  giveaway.winnerIds = await drawWinners(client, giveaway, giveaway.winnerCount);
  await save();

  await refreshMessage(client, giveaway);
  const { channel, message } = await fetchGiveawayMessage(client, giveaway);
  const content = giveaway.winnerIds.length
    ? `🎉 Selamat ${giveaway.winnerIds.map((id) => `<@${id}>`).join(', ')}! Kamu menang **${giveaway.prize}**! Hubungi <@${giveaway.hostId}> untuk klaim hadiahnya.`
    : `😢 Giveaway **${giveaway.prize}** selesai tanpa pemenang karena tidak ada peserta.`;
  const payload = { content, allowedMentions: { users: giveaway.winnerIds } };

  await (message ? message.reply(payload) : channel?.send(payload))
    ?.catch((error) => console.error(`Error announcing giveaway #${giveaway.id}:`, error.message));
  console.log(`🎉 Giveaway #${giveaway.id} ended: ${giveaway.winnerIds.length} winner(s)`);
}

// ── Commands ──────────────────────────────────────────────

async function handleStart(interaction) {
  const prize = interaction.options.getString('hadiah').trim();
  const duration = parseDuration(interaction.options.getString('durasi'));
  const winnerCount = interaction.options.getInteger('pemenang') ?? 1;
  const description = interaction.options.getString('deskripsi')?.trim() || null;
  const channel = interaction.options.getChannel('channel') ?? interaction.channel;

  // The bot posts with its own permissions, so the host must be allowed to post in that channel too
  if (!channel.permissionsFor(interaction.member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
    await interaction.reply({ content: `Kamu sendiri tidak bisa mengirim pesan di ${channel}, jadi giveaway tidak bisa dibuat di sana.`, flags: MessageFlags.Ephemeral });
    return;
  }
  if (!duration || duration < MINUTE_MS || duration > MAX_DURATION_MS) {
    await interaction.reply({
      content: 'Durasi harus antara 1 menit sampai 30 hari. Contoh: `30m`, `2j`, `3d`, `1d12j`.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const giveaway = {
    id: takeId(data, interaction.guildId),
    guildId: interaction.guildId,
    channelId: channel.id,
    messageId: null,
    prize,
    description,
    winnerCount,
    hostId: interaction.user.id,
    endsAt: Date.now() + duration,
    participants: [],
    winnerIds: [],
    ended: false,
  };

  const eventsRoleId = getSetting(interaction.guildId, 'eventsRoleId');
  const ping = eventsRoleId ? `<@&${eventsRoleId}> ` : '';
  let message;
  try {
    message = await channel.send({
      content: `${ping}🎉 **Giveaway baru!**`,
      embeds: [buildEmbed(giveaway)],
      components: [buildButton(giveaway)],
      allowedMentions: { roles: eventsRoleId ? [eventsRoleId] : [] },
    });
  } catch (error) {
    releaseId(data, interaction.guildId);
    console.error('Error starting giveaway:', error.message);
    await interaction.reply({
      content: `Aku tidak bisa mengirim pesan ke ${channel}. Cek izin bot di channel itu ya.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  giveaway.messageId = message.id;
  data.items.push(giveaway);
  await save();
  await interaction.reply({
    content: `✅ Giveaway **#${giveaway.id}** dimulai di ${channel}, berakhir ${discordTime(giveaway.endsAt, 'R')}.`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleEndNow(interaction) {
  const giveaway = findGiveaway(interaction.options.getInteger('nomor'), interaction.guildId);
  if (!giveaway || giveaway.ended) {
    await interaction.reply({ content: 'Giveaway itu tidak ditemukan atau sudah selesai.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await endGiveaway(interaction.client, giveaway);
  await interaction.editReply(`✅ Giveaway **#${giveaway.id}** diakhiri dan pemenang sudah diundi.`);
}

async function handleReroll(interaction) {
  const giveaway = findGiveaway(interaction.options.getInteger('nomor'), interaction.guildId);
  if (!giveaway || !giveaway.ended) {
    await interaction.reply({
      content: 'Giveaway itu tidak ditemukan atau belum selesai. Giveaway hanya bisa diundi ulang sampai 7 hari setelah selesai.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const count = interaction.options.getInteger('jumlah') ?? 1;
  const newWinners = await drawWinners(interaction.client, giveaway, count, giveaway.winnerIds);
  if (!newWinners.length) {
    await interaction.editReply('Tidak ada peserta lain yang bisa diundi.');
    return;
  }

  giveaway.winnerIds.push(...newWinners);
  await save();
  await refreshMessage(interaction.client, giveaway);

  const { message, channel } = await fetchGiveawayMessage(interaction.client, giveaway);
  const payload = {
    content: `🔁 Undi ulang! Selamat ${newWinners.map((id) => `<@${id}>`).join(', ')}, kamu menang **${giveaway.prize}**!`,
    allowedMentions: { users: newWinners },
  };
  await (message ? message.reply(payload) : channel?.send(payload))?.catch(() => {});
  await interaction.editReply(`✅ Pemenang baru: ${newWinners.map((id) => `<@${id}>`).join(', ')}`);
}

async function handleList(interaction) {
  const items = data.items
    .filter((g) => g.guildId === interaction.guildId)
    .sort((a, b) => a.endsAt - b.endsAt);

  const content = items.length
    ? items.slice(-15).map((g) => `\`#${g.id}\` **${truncate(g.prize, 80)}** — ${g.ended ? 'selesai' : `berakhir ${discordTime(g.endsAt, 'R')}`} • ${g.participants.length} peserta`).join('\n')
    : 'Belum ada giveaway. Mulai pakai `/giveaway mulai`.';

  await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

async function handleGiveaway(interaction) {
  const subcommand = interaction.options.getSubcommand();
  // Checked here too, not only through Discord's command permissions (an admin could widen those)
  if (subcommand !== 'daftar' && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageEvents)) {
    await interaction.reply({ content: 'Cuma admin (izin Manage Events) yang bisa mengatur giveaway.', flags: MessageFlags.Ephemeral });
    return undefined;
  }
  if (subcommand === 'mulai') return handleStart(interaction);
  if (subcommand === 'akhiri') return handleEndNow(interaction);
  if (subcommand === 'undiulang') return handleReroll(interaction);
  if (subcommand === 'daftar') return handleList(interaction);
  return undefined;
}

// "Ikut 🎉" button: join, or leave when clicked again
async function handleGiveawayButton(interaction) {
  const id = Number(interaction.customId.split(':')[1]);
  const giveaway = findGiveaway(id, interaction.guildId);

  if (!giveaway || giveaway.ended) {
    await interaction.reply({ content: 'Giveaway ini sudah selesai.', flags: MessageFlags.Ephemeral });
    return;
  }

  const index = giveaway.participants.indexOf(interaction.user.id);
  if (index === -1) {
    giveaway.participants.push(interaction.user.id);
    await interaction.reply({
      content: `🎉 Kamu ikut giveaway **${giveaway.prize}**! Semoga beruntung 🍀\n-# Klik tombolnya lagi kalau mau batal ikut.`,
      flags: MessageFlags.Ephemeral,
    });
  } else {
    giveaway.participants.splice(index, 1);
    await interaction.reply({
      content: `Kamu batal ikut giveaway **${giveaway.prize}**.`,
      flags: MessageFlags.Ephemeral,
    });
  }
  await save();

  // Update the participant count, batched so many clicks don't spam edits
  if (!pendingCountUpdates.has(`${giveaway.guildId}:${giveaway.id}`)) {
    pendingCountUpdates.add(`${giveaway.guildId}:${giveaway.id}`);
    setTimeout(() => {
      pendingCountUpdates.delete(`${giveaway.guildId}:${giveaway.id}`);
      if (!giveaway.ended) refreshMessage(interaction.client, giveaway);
    }, COUNT_UPDATE_DELAY_MS);
  }
}

async function checkGiveaways(client) {
  const now = Date.now();
  for (const giveaway of data.items) {
    if (!giveaway.ended && giveaway.endsAt <= now) await endGiveaway(client, giveaway);
  }

  const before = data.items.length;
  data.items = data.items.filter((g) => !g.ended || g.endsAt > now - KEEP_ENDED_MS);
  if (data.items.length !== before) await save();
}

function startGiveaways(client) {
  setInterval(() => checkGiveaways(client).catch(console.error), TICK_MS);
  checkGiveaways(client).catch(console.error);
}

module.exports = { handleGiveaway, handleGiveawayButton, startGiveaways };
