// /confess: anonymous confessions posted straight to #confessions.
// Members only see "Confession #N". The sender is stored so admins can look it up with
// /confess cek if a confession breaks the rules. Links and pings are not allowed.
const { EmbedBuilder, MessageFlags, PermissionFlagsBits, ChannelType } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getGuildChannel } = require('../guildSettings');

const DATA_FILE = 'confessions.json';
const COOLDOWN_MS = 10 * 60 * 1000;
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

  // AI check before it goes public (threats, doxxing, harassment of a real person, ...)
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const verdict = await moderate(text, interaction.guild.name);
  if (verdict) {
    await interaction.editReply(`🚫 Confession-nya tidak bisa diposting: ${verdict}. Coba tulis ulang tanpa bagian itu ya.`);
    return;
  }

  // Reserve the number before sending, so two confessions at once never share a number
  const number = data.nextNumber;
  data.nextNumber += 1;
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
    if (data.nextNumber === number + 1) data.nextNumber = number; // give the number back
    console.error('Error posting confession:', error.message);
    await interaction.editReply('Gagal mengirim confession, coba lagi nanti ya 🙏');
    return;
  }

  data.items[number] = { authorId: interaction.user.id, messageId: message.id, createdAt: Date.now() };
  lastSentAt.set(cooldownKey, Date.now());
  await save(guildId);
  await interaction.editReply(`🤫 Confession **#${number}** sudah terkirim tanpa nama: ${message.url}`);
}

const MODERATION_SCHEMA = {
  type: 'object',
  properties: { allowed: { type: 'boolean' }, reason: { type: 'string' } },
  required: ['allowed', 'reason'],
  additionalProperties: false,
};

// Returns a short reason if the confession must not be posted, or null if it's fine.
// Normal confessions (crushes, feelings, venting, jokes, mild swearing) are allowed. If the AI fails,
// the confession is posted (the old behavior).
async function moderate(text, serverName) {
  try {
    const { allowed, reason } = await require('../ai').generateJson({
      system: `You review anonymous confessions before they are posted in the Discord server "${serverName}" (Indonesian community).
Block ONLY: threats or violence against someone, doxxing or personal info (addresses, phone numbers, real full names with accusations),
targeted harassment or humiliation of a specific identifiable person, sexual content involving minors, explicit sexual content,
hate against a group, or self-harm encouragement. Everything else is allowed: crushes, feelings, venting, secrets, jokes, mild swearing.
If unsure, allow. reason: a short casual Indonesian phrase (empty when allowed).`,
      content: text,
      schema: MODERATION_SCHEMA,
      maxTokens: 2048,
      effort: 'low',
    });
    return allowed === false ? (reason?.trim() || 'isinya melanggar aturan') : null;
  } catch (error) {
    require('../ai').logApiError('confess check', error);
    return null;
  }
}

// Admins only: who sent confession #N (for rule-breaking confessions)
async function handleCheck(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'Cuma admin yang bisa mengecek pengirim confession.', flags: MessageFlags.Ephemeral });
    return;
  }
  const number = interaction.options.getInteger('nomor');
  const item = store.get(interaction.guildId).items[number];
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
  const sub = interaction.options.getSubcommand();
  if (sub === 'kirim') return handleSend(interaction);
  if (sub === 'cek') return handleCheck(interaction);
  return undefined;
}

module.exports = { handleConfess, findConfessionChannel };
