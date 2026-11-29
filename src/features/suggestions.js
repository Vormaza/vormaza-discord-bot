// /saran: members post suggestions to #feedback, others vote with 👍/👎,
// and admins set a status (accepted, in progress, done, rejected). Saved to data/suggestions.json.
const { EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { loadJson, saveJson } = require('../storage');
const { FEEDBACK_CHANNEL_ID, YOIGAN_GUILD_ID } = require('../config');
const { getDisplayName, truncate } = require('../utils');

const DATA_FILE = 'suggestions.json';
const COOLDOWN_MS = 2 * 60 * 1000; // per member, keeps #feedback tidy

const STATUSES = {
  menunggu: { label: '🕓 Menunggu tanggapan', color: 0x99aab5 },
  diterima: { label: '✅ Diterima', color: 0x57f287 },
  dikerjakan: { label: '🛠️ Sedang dikerjakan', color: 0xfee75c },
  selesai: { label: '🎉 Sudah jadi', color: 0x5865f2 },
  ditolak: { label: '❌ Ditolak', color: 0xed4245 },
};
const STATUS_CHOICES = Object.entries(STATUSES)
  .filter(([value]) => value !== 'menunggu')
  .map(([value, { label }]) => ({ name: label, value }));

const data = loadJson(DATA_FILE, { nextId: 1, items: {} });
const lastPostByUser = new Map();

function save() {
  return saveJson(DATA_FILE, data).catch((error) => console.error('Error saving suggestions:', error.message));
}

function buildEmbed(suggestion) {
  const status = STATUSES[suggestion.status];
  const embed = new EmbedBuilder()
    .setColor(status.color)
    .setAuthor({ name: suggestion.authorName, iconURL: suggestion.authorAvatar ?? undefined })
    .setTitle(`💡 Saran #${suggestion.id}`)
    .setDescription(suggestion.text)
    .addFields({ name: 'Status', value: status.label })
    .setFooter({ text: 'Vote pakai 👍 / 👎 • Kirim saranmu pakai /saran kirim' });
  if (suggestion.note) embed.addFields({ name: 'Catatan admin', value: suggestion.note });
  return embed;
}

async function handleSubmit(interaction) {
  const text = interaction.options.getString('isi').trim();
  const waitMs = (lastPostByUser.get(interaction.user.id) ?? 0) + COOLDOWN_MS - Date.now();
  if (waitMs > 0) {
    await interaction.reply({
      content: `Tunggu ${Math.ceil(waitMs / 1000)} detik lagi sebelum mengirim saran berikutnya ya.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const channel = await interaction.client.channels.fetch(FEEDBACK_CHANNEL_ID).catch(() => null);
  if (!channel) {
    await interaction.reply({ content: 'Channel saran tidak ditemukan. Kabari admin ya.', flags: MessageFlags.Ephemeral });
    return;
  }

  const suggestion = {
    id: data.nextId++,
    authorId: interaction.user.id,
    authorName: getDisplayName(interaction.member, interaction.user),
    authorAvatar: interaction.user.displayAvatarURL(),
    text: truncate(text, 1000),
    status: 'menunggu',
    note: null,
    channelId: channel.id,
    messageId: null,
    createdAt: Date.now(),
  };

  let message;
  try {
    message = await channel.send({ embeds: [buildEmbed(suggestion)], allowedMentions: { parse: [] } });
    await message.react('👍');
    await message.react('👎');
  } catch (error) {
    data.nextId -= 1;
    console.error('Error posting suggestion:', error.message);
    await interaction.reply({ content: 'Gagal mengirim saran, coba lagi nanti ya 🙏', flags: MessageFlags.Ephemeral });
    return;
  }

  suggestion.messageId = message.id;
  data.items[suggestion.id] = suggestion;
  lastPostByUser.set(interaction.user.id, Date.now());
  await save();

  await interaction.reply({
    content: `💡 Makasih! Saranmu sudah diposting sebagai **#${suggestion.id}** di ${channel}: ${message.url}`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleRespond(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'Cuma admin yang bisa menanggapi saran.', flags: MessageFlags.Ephemeral });
    return;
  }

  const id = interaction.options.getInteger('nomor');
  const suggestion = data.items[id];
  if (!suggestion) {
    await interaction.reply({ content: `Saran #${id} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
    return;
  }

  suggestion.status = interaction.options.getString('status');
  suggestion.note = interaction.options.getString('catatan')?.trim() || null;
  await save();

  const channel = await interaction.client.channels.fetch(suggestion.channelId).catch(() => null);
  const message = await channel?.messages.fetch(suggestion.messageId).catch(() => null);
  await message?.edit({ embeds: [buildEmbed(suggestion)] }).catch(() => {});

  const status = STATUSES[suggestion.status].label;
  await message?.reply({
    content: `<@${suggestion.authorId}> saranmu **#${id}** ditanggapi: **${status}**${suggestion.note ? `\n> ${suggestion.note}` : ''}`,
    allowedMentions: { users: [suggestion.authorId] },
  }).catch(() => {});

  await interaction.reply({ content: `✅ Saran #${id} diubah menjadi **${status}**.`, flags: MessageFlags.Ephemeral });
}

async function handleSaran(interaction) {
  if (interaction.guildId !== YOIGAN_GUILD_ID) {
    await interaction.reply({ content: 'Kotak saran cuma ada di server YoiGan!.', flags: MessageFlags.Ephemeral });
    return undefined;
  }
  const sub = interaction.options.getSubcommand();
  if (sub === 'kirim') return handleSubmit(interaction);
  if (sub === 'tanggapi') return handleRespond(interaction);
  return undefined;
}

// For the monthly report: suggestions nobody has responded to yet
function getPendingCount() {
  return Object.values(data.items).filter((s) => s.status === 'menunggu').length;
}

module.exports = { handleSaran, STATUS_CHOICES, getPendingCount };
