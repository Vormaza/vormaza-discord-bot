// /saran: members post suggestions to the server's suggestion channel, others vote with 👍/👎,
// and admins set a status (accepted, in progress, done, rejected). Per server (data/guilds/<id>/suggestions.json).
const { EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getGuildChannel } = require('../guildSettings');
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

const store = createGuildStore(DATA_FILE, () => ({ nextId: 1, items: {} }));
const lastPostByUser = new Map(); // `${guildId}:${userId}` -> timestamp

function save(guildId) {
  return store.save(guildId).catch((error) => console.error('Error saving suggestions:', error.message));
}

function buildEmbed(suggestion) {
  const status = STATUSES[suggestion.status];
  const embed = new EmbedBuilder()
    .setColor(status.color)
    .setAuthor({ name: suggestion.authorName, iconURL: suggestion.authorAvatar ?? undefined })
    .setTitle(`💡 Saran #${suggestion.id}`)
    .setDescription(suggestion.text)
    .addFields({ name: 'Status', value: status.label, inline: true });
  if (suggestion.category) embed.addFields({ name: 'Kategori', value: suggestion.category, inline: true });
  if (suggestion.similarTo) embed.addFields({ name: 'Mirip', value: `Saran #${suggestion.similarTo}`, inline: true });
  embed
    .setFooter({ text: 'Vote pakai 👍 / 👎 • Kirim saranmu pakai /saran kirim' });
  if (suggestion.note) embed.addFields({ name: 'Catatan admin', value: suggestion.note });
  return embed;
}

async function handleSubmit(interaction) {
  const { guildId } = interaction;
  const data = store.get(guildId);
  const cooldownKey = `${guildId}:${interaction.user.id}`;
  const text = interaction.options.getString('isi').trim();
  const linkProblem = require('./guard').repostLinkProblem(text);
  if (linkProblem) {
    await interaction.reply({ content: linkProblem, flags: MessageFlags.Ephemeral });
    return;
  }
  const waitMs = (lastPostByUser.get(cooldownKey) ?? 0) + COOLDOWN_MS - Date.now();
  if (waitMs > 0) {
    await interaction.reply({
      content: `Tunggu ${Math.ceil(waitMs / 1000)} detik lagi sebelum mengirim saran berikutnya ya.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const channel = getGuildChannel(interaction.client, guildId, 'feedbackChannelId');
  if (!channel) {
    await interaction.reply({ content: 'Channel saran belum diatur di server ini. Admin bisa mengaturnya di `/pengaturan`.', flags: MessageFlags.Ephemeral });
    return;
  }

  // AI: category and whether a similar open suggestion already exists (can take a second or two)
  lastPostByUser.set(cooldownKey, Date.now()); // set now, so two quick submits can't both pass
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { category, similarTo } = await classify(text, data);

  const suggestion = {
    category,
    similarTo,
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
    lastPostByUser.delete(cooldownKey); // nothing was posted: allow a retry right away
    console.error('Error posting suggestion:', error.message);
    await interaction.editReply('Gagal mengirim saran, coba lagi nanti ya 🙏');
    return;
  }

  suggestion.messageId = message.id;
  data.items[suggestion.id] = suggestion;
  await save(guildId);

  const similarNote = similarTo ? `\nSaran mirip sudah ada di **#${similarTo}**, kasih 👍 di sana juga ya.` : '';
  await interaction.editReply(`💡 Makasih! Saranmu sudah diposting sebagai **#${suggestion.id}** di ${channel}: ${message.url}${similarNote}`);
}

const CATEGORIES = ['Fitur bot', 'Event & kegiatan', 'Channel & role', 'Aturan & moderasi', 'Game & minigame', 'Lainnya'];
const CLASSIFY_SCHEMA = {
  type: 'object',
  properties: {
    category: { type: 'string', enum: CATEGORIES },
    similar_to: { type: ['integer', 'null'] },
  },
  required: ['category', 'similar_to'],
  additionalProperties: false,
};

// AI category + the number of an open suggestion that asks for basically the same thing (or null)
async function classify(text, data) {
  const open = Object.values(data.items)
    .filter((s) => ['menunggu', 'diterima', 'dikerjakan'].includes(s.status))
    .slice(-40)
    .map((s) => ({ id: s.id, text: truncate(s.text, 200) }));
  try {
    const result = await require('../ai').generateJson({
      system: 'Classify a Discord server suggestion into one category, and if one of the open suggestions asks for basically the same thing, give its id (otherwise null).',
      content: JSON.stringify({ new_suggestion: text, open_suggestions: open }),
      schema: CLASSIFY_SCHEMA,
      maxTokens: 2048,
      effort: 'low',
    });
    const similarTo = open.some((s) => s.id === result.similar_to) ? result.similar_to : null;
    return { category: CATEGORIES.includes(result.category) ? result.category : null, similarTo };
  } catch (error) {
    require('../ai').logApiError('saran classify', error);
    return { category: null, similarTo: null };
  }
}

async function handleRespond(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'Cuma admin yang bisa menanggapi saran.', flags: MessageFlags.Ephemeral });
    return;
  }

  const data = store.get(interaction.guildId);
  const id = interaction.options.getInteger('nomor');
  const suggestion = data.items[id];
  if (!suggestion) {
    await interaction.reply({ content: `Saran #${id} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
    return;
  }

  suggestion.status = interaction.options.getString('status');
  suggestion.note = interaction.options.getString('catatan')?.trim() || null;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral }); // editing the post below can be slow
  await save(interaction.guildId);

  const channel = await interaction.client.channels.fetch(suggestion.channelId).catch(() => null);
  const message = await channel?.messages.fetch(suggestion.messageId).catch(() => null);
  await message?.edit({ embeds: [buildEmbed(suggestion)] }).catch(() => {});

  const status = STATUSES[suggestion.status].label;
  await message?.reply({
    content: `<@${suggestion.authorId}> saranmu **#${id}** ditanggapi: **${status}**${suggestion.note ? `\n> ${suggestion.note}` : ''}`,
    allowedMentions: { users: [suggestion.authorId] },
  }).catch(() => {});

  await interaction.editReply(`✅ Saran #${id} diubah menjadi **${status}**.`);
}

async function handleSaran(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === 'kirim') return handleSubmit(interaction);
  if (sub === 'tanggapi') return handleRespond(interaction);
  return undefined;
}

// For the monthly report: suggestions nobody has responded to yet
function getPendingCount(guildId) {
  return Object.values(store.get(guildId).items).filter((s) => s.status === 'menunggu').length;
}

module.exports = { handleSaran, STATUS_CHOICES, getPendingCount };
