// /confess: anonymous confessions posted straight to #confessions.
// Members only see "Confession #N". The sender is stored so admins can look it up with
// /confess cek if a confession breaks the rules. Links and pings are not allowed.
const { EmbedBuilder, MessageFlags, PermissionFlagsBits, ChannelType } = require('discord.js');
const { loadJson, saveJson } = require('../storage');
const { YOIGAN_GUILD_ID } = require('../config');

const DATA_FILE = 'confessions.json';
const COOLDOWN_MS = 10 * 60 * 1000;
const COLORS = [0xe91e63, 0x9b59b6, 0x3498db, 0x1abc9c, 0xf1c40f, 0xe67e22];

// items: { number: { authorId, messageId, createdAt } }
const data = loadJson(DATA_FILE, { nextNumber: 1, items: {} });
const lastSentAt = new Map();

function save() {
  return saveJson(DATA_FILE, data).catch((error) => console.error('Error saving confessions:', error.message));
}

// #confessions, found by name so no ID needs to be configured
function findConfessionChannel(guild) {
  return guild.channels.cache.find((c) => c.type === ChannelType.GuildText && /confess/i.test(c.name)) ?? null;
}

async function handleSend(interaction) {
  const text = interaction.options.getString('isi').trim();
  const waitMs = (lastSentAt.get(interaction.user.id) ?? 0) + COOLDOWN_MS - Date.now();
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

  const number = data.nextNumber;
  const embed = new EmbedBuilder()
    .setColor(COLORS[number % COLORS.length])
    .setTitle(`🤫 Confession #${number}`)
    .setDescription(text)
    .setFooter({ text: 'Anonim • kirim punyamu pakai /confess kirim' })
    .setTimestamp();

  let message;
  try {
    message = await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    console.error('Error posting confession:', error.message);
    await interaction.reply({ content: 'Gagal mengirim confession, coba lagi nanti ya 🙏', flags: MessageFlags.Ephemeral });
    return;
  }

  data.nextNumber += 1;
  data.items[number] = { authorId: interaction.user.id, messageId: message.id, createdAt: Date.now() };
  lastSentAt.set(interaction.user.id, Date.now());
  await save();
  await interaction.reply({ content: `🤫 Confession **#${number}** sudah terkirim tanpa nama: ${message.url}`, flags: MessageFlags.Ephemeral });
}

// Admins only: who sent confession #N (for rule-breaking confessions)
async function handleCheck(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'Cuma admin yang bisa mengecek pengirim confession.', flags: MessageFlags.Ephemeral });
    return;
  }
  const number = interaction.options.getInteger('nomor');
  const item = data.items[number];
  if (!item) {
    await interaction.reply({ content: `Confession #${number} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
    return;
  }
  console.log(`🔎 ${interaction.user.tag} checked the sender of confession #${number}`);
  await interaction.reply({
    content: `Confession **#${number}** dikirim oleh <@${item.authorId}> (\`${item.authorId}\`). Info ini cuma terlihat olehmu.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

async function handleConfess(interaction) {
  if (interaction.guildId !== YOIGAN_GUILD_ID) {
    await interaction.reply({ content: 'Confess cuma ada di server YoiGan!.', flags: MessageFlags.Ephemeral });
    return undefined;
  }
  const sub = interaction.options.getSubcommand();
  if (sub === 'kirim') return handleSend(interaction);
  if (sub === 'cek') return handleCheck(interaction);
  return undefined;
}

module.exports = { handleConfess, findConfessionChannel };
