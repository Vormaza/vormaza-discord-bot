// /confess: anonymous confessions posted straight to #confessions.
// Members only see "Confession #N". The sender is stored so admins can look it up with
// /confess cek if a confession breaks the rules. Links and pings are not allowed.
const { EmbedBuilder, MessageFlags, PermissionFlagsBits, ChannelType } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getGuildChannel } = require('../guildSettings');

const DATA_FILE = 'confessions.json';
const COOLDOWN_MS = 10 * 60 * 1000;
const SENDER_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const COLORS = [0xe91e63, 0x9b59b6, 0x3498db, 0x1abc9c, 0xf1c40f, 0xe67e22];

// items: { number: { authorId, messageId, createdAt } }
// Per server: numbering and senders never mix between servers
const store = createGuildStore(DATA_FILE, () => ({ nextNumber: 1, items: {} }));
const lastSentAt = new Map(); // `${guildId}:${userId}` -> timestamp

function save(guildId) {
  return store.save(guildId).catch((error) => console.error('Error saving confessions:', error.message));
}

// The server's confessions channel: set in /pengaturan, or found by name ("confessions")
function findConfessionChannel(guild) {
  return getGuildChannel(guild.client, guild.id, 'confessionsChannelId')
    ?? guild.channels.cache.find((c) => c.type === ChannelType.GuildText && /confess/i.test(c.name))
    ?? null;
}

async function handleSend(interaction) {
  const { guildId } = interaction;
  const data = store.get(guildId);
  const cooldownKey = `${guildId}:${interaction.user.id}`;
  const text = interaction.options.getString('isi').trim();
  const waitMs = (lastSentAt.get(cooldownKey) ?? 0) + COOLDOWN_MS - Date.now();
  if (waitMs > 0) {
    await interaction.reply({ content: `Tunggu ${Math.ceil(waitMs / 60000)} menit lagi sebelum confess lagi ya.`, flags: MessageFlags.Ephemeral });
    return;
  }
  if (/https?:\/\/|discord\.gg\/|www\./i.test(text)) {
    await interaction.reply({ content: 'Confession tidak boleh berisi link ya.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (/<@[!&]?\d+>|@everyone|@here/.test(text)) {
    await interaction.reply({ content: 'Confession tidak boleh mention orang atau role. Tulis namanya saja kalau perlu.', flags: MessageFlags.Ephemeral });
    return;
  }

  const channel = findConfessionChannel(interaction.guild);
  if (!channel) {
    await interaction.reply({ content: 'Channel confessions tidak ditemukan. Kabari admin ya.', flags: MessageFlags.Ephemeral });
    return;
  }

  // Cooldown starts now, so two quick submits can't both get through
  lastSentAt.set(cooldownKey, Date.now());
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  // Reserve the number before sending, so two confessions at once never share a number
  const number = data.nextNumber;
  data.nextNumber += 1;
  const embed = new EmbedBuilder()
    .setColor(COLORS[number % COLORS.length])
    .setTitle(`🤫 Confession #${number}`)
    .setDescription(text)
    .setFooter({ text: 'Anonim • admin hanya bisa melihat pengirim kalau melanggar aturan • /confess kirim' })
    .setTimestamp();

  let message;
  try {
    message = await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    if (data.nextNumber === number + 1) data.nextNumber = number; // give the number back
    lastSentAt.delete(cooldownKey); // nothing was posted: allow a retry right away
    console.error('Error posting confession:', error.message);
    await interaction.editReply('Gagal mengirim confession, coba lagi nanti ya 🙏');
    return;
  }

  data.items[number] = { authorId: interaction.user.id, messageId: message.id, createdAt: Date.now() };
  // The sender is only kept for a while (long enough for rule-breaking ones to be checked)
  for (const item of Object.values(data.items)) {
    if (item.authorId && Date.now() - item.createdAt > SENDER_KEPT_MS) delete item.authorId;
  }
  await save(guildId);
  await interaction.editReply(`🤫 Confession **#${number}** sudah terkirim tanpa nama: ${message.url}\n`
    + '-# Member lain tidak bisa tahu pengirimnya. Admin hanya bisa melihatnya kalau confession melanggar aturan (dan itu tercatat di channel mod), dan datanya dihapus setelah 30 hari.');
}

// Admins only: who sent confession #N (for rule-breaking confessions)
async function handleCheck(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'Cuma admin yang bisa mengecek pengirim confession.', flags: MessageFlags.Ephemeral });
    return;
  }
  const number = interaction.options.getInteger('nomor');
  const reason = interaction.options.getString('alasan')?.trim() || '-';
  const item = store.get(interaction.guildId).items[number];
  if (!item) {
    await interaction.reply({ content: `Confession #${number} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
    return;
  }
  if (!item.authorId) {
    await interaction.reply({ content: `Pengirim confession #${number} sudah tidak disimpan (lebih dari 30 hari).`, flags: MessageFlags.Ephemeral });
    return;
  }
  console.log(`🔎 ${interaction.user.tag} checked the sender of confession #${number}`);
  // Every check is visible to the other mods, so the sender is never looked up quietly
  const modChannel = require('../guildSettings').getGuildChannel(interaction.client, interaction.guildId, 'modChannelId');
  await modChannel?.send({
    content: `🔎 ${interaction.user} melihat pengirim confession **#${number}**. Alasan: ${reason}`,
    allowedMentions: { parse: [] },
  }).catch(() => {});
  await interaction.reply({
    content: `Confession **#${number}** dikirim oleh <@${item.authorId}> (\`${item.authorId}\`). Info ini cuma terlihat olehmu.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

async function handleConfess(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === 'kirim') return handleSend(interaction);
  if (sub === 'cek') return handleCheck(interaction);
  return undefined;
}

module.exports = { handleConfess, findConfessionChannel };
