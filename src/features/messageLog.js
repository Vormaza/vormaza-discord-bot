// Message log: deleted and edited messages are copied to the mod channel (or a log channel set with
// /pengaturan), so a rude message deleted before a mod saw it still leaves a trace.
// Only messages the bot saw since it started are known (Discord sends no content for older ones).
// Deletions the bot did itself (/bersihkan, the server guard) are skipped: those have their own reports.
const { AuditLogEvent, EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { getSetting, setSetting, getGuildChannel } = require('../guildSettings');
const { truncate } = require('../utils');

const DELETE_COLOR = 0xed4245;
const EDIT_COLOR = 0xfee75c;
const SKIP_TTL_MS = 60 * 1000;
const BULK_PREVIEW = 15;

const skipped = new Map(); // messageId -> time it was marked

function isEnabled(guildId) {
  return getSetting(guildId, 'messageLog') !== false;
}

async function setEnabled(guildId, enabled) {
  await setSetting(guildId, 'messageLog', enabled ? true : false);
}

// The bot is about to delete these itself: don't log them
function skipDeletes(ids) {
  const now = Date.now();
  for (const id of ids) skipped.set(id, now);
  for (const [id, at] of skipped) if (now - at > SKIP_TTL_MS) skipped.delete(id);
}

function wasSkipped(id) {
  const at = skipped.get(id);
  if (at === undefined) return false;
  skipped.delete(id);
  return Date.now() - at <= SKIP_TTL_MS;
}

function logChannelFor(client, guildId) {
  return getGuildChannel(client, guildId, 'messageLogChannelId') ?? getGuildChannel(client, guildId, 'modChannelId');
}

// Messages worth logging: a member's own message in this server, content known
function loggable(message, logChannel) {
  if (!message?.guildId || message.partial || !message.author) return false;
  if (message.author.bot || message.webhookId || message.system) return false;
  if (!logChannel || message.channelId === logChannel.id) return false;
  return Boolean(message.content || message.attachments?.size || message.stickers?.size);
}

function attachmentText(message) {
  const names = [
    ...[...(message.attachments?.values() ?? [])].map((a) => `📎 ${a.name}`),
    ...[...(message.stickers?.values() ?? [])].map((s) => `🏷️ stiker ${s.name}`),
  ];
  return names.length ? truncate(names.join('\n'), 1000) : null;
}

const quote = (text, max) => (text ? truncate(text, max) : '*(tanpa teks)*');

// Who deleted someone else's message, when the bot may read the audit log and the entry is fresh
async function findDeleter(message) {
  const guild = message.guild;
  if (!guild?.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) return null;
  try {
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MessageDelete, limit: 5 });
    const entry = logs.entries.find((e) => e.target?.id === message.author.id
      && e.extra?.channel?.id === message.channelId
      && Date.now() - e.createdTimestamp < 15000);
    return entry?.executor ?? null;
  } catch {
    return null;
  }
}

async function handleMessageDelete(message) {
  if (!message.guildId || !isEnabled(message.guildId)) return;
  if (wasSkipped(message.id)) return;
  const logChannel = logChannelFor(message.client, message.guildId);
  if (!loggable(message, logChannel)) return;

  const deleter = await findDeleter(message);
  const embed = new EmbedBuilder()
    .setColor(DELETE_COLOR)
    .setAuthor({ name: `${message.author.username} · pesan dihapus`, iconURL: message.author.displayAvatarURL() })
    .setDescription(quote(message.content, 3500))
    .addFields(
      { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
      { name: 'Pengirim', value: `<@${message.author.id}>`, inline: true },
      { name: 'Dikirim', value: `<t:${Math.floor(message.createdTimestamp / 1000)}:R>`, inline: true },
    )
    .setFooter({ text: `User ${message.author.id} · Pesan ${message.id}` })
    .setTimestamp();
  if (deleter && deleter.id !== message.author.id) embed.addFields({ name: 'Dihapus oleh', value: `<@${deleter.id}>`, inline: true });
  const files = attachmentText(message);
  if (files) embed.addFields({ name: 'Lampiran', value: files });

  await logChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function handleMessageDeleteBulk(messages, channel) {
  const guildId = channel?.guildId;
  if (!guildId || !isEnabled(guildId)) return;
  const logChannel = logChannelFor(channel.client, guildId);
  const kept = [...messages.values()].filter((m) => !wasSkipped(m.id));
  if (!kept.length || !logChannel || channel.id === logChannel.id) return;

  const known = kept.filter((m) => loggable(m, logChannel))
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const lines = known.slice(0, BULK_PREVIEW).map((m) => `**${m.author.username}**: ${truncate((m.content || attachmentText(m) || '').replace(/\n/g, ' '), 150)}`);
  const unknown = kept.length - known.length;
  const more = known.length - lines.length;
  const extra = [
    more > 0 && `…dan ${more} pesan lain`,
    unknown > 0 && `${unknown} pesan lama yang isinya tidak tersimpan`,
  ].filter(Boolean);

  const embed = new EmbedBuilder()
    .setColor(DELETE_COLOR)
    .setTitle(`🧹 ${kept.length} pesan dihapus sekaligus`)
    .setDescription(truncate([...lines, ...extra.map((t) => `-# ${t}`)].join('\n') || '*(isi tidak tersimpan)*', 4000))
    .addFields({ name: 'Channel', value: `<#${channel.id}>`, inline: true })
    .setTimestamp();
  await logChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function handleMessageEdit(oldMessage, newMessage) {
  if (!newMessage.guildId || !isEnabled(newMessage.guildId)) return;
  // Without the old version there is nothing to compare (message older than the bot's cache)
  if (!oldMessage || oldMessage.partial) return;
  if (oldMessage.content === newMessage.content) return; // only an embed or pin changed
  const logChannel = logChannelFor(newMessage.client, newMessage.guildId);
  if (!loggable(oldMessage, logChannel)) return;

  const embed = new EmbedBuilder()
    .setColor(EDIT_COLOR)
    .setAuthor({ name: `${oldMessage.author.username} · pesan diedit`, iconURL: oldMessage.author.displayAvatarURL() })
    .setDescription(`[Lihat pesan](${newMessage.url}) di <#${newMessage.channelId}> · <@${oldMessage.author.id}>`)
    .addFields(
      { name: 'Sebelum', value: quote(oldMessage.content, 1000) },
      { name: 'Sesudah', value: quote(newMessage.content, 1000) },
    )
    .setFooter({ text: `User ${oldMessage.author.id} · Pesan ${oldMessage.id}` })
    .setTimestamp();
  await logChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

module.exports = {
  isEnabled,
  setEnabled,
  skipDeletes,
  handleMessageDelete,
  handleMessageDeleteBulk,
  handleMessageEdit,
};
