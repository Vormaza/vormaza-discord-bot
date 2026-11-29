// Right-click a message → Apps → "Laporkan ke mod": members privately report a message.
// The bot forwards it to #mod with a link, the reason, and a short AI summary.
const {
  ActionRowBuilder,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { generateText, logApiError } = require('../ai');
const { getGuildChannel } = require('../guildSettings');
const { getAuthorName, getDisplayName, describeMessage, truncate } = require('../utils');

const REPORT_COMMAND = 'Laporkan ke mod';
const PENDING_TTL_MS = 15 * 60 * 1000;

const SUMMARY_SYSTEM_PROMPT = `Kamu membantu moderator sebuah server Discord komunitas Indonesia.
Diberi pesan yang dilaporkan member dan alasan laporannya, tulis 1-2 kalimat singkat dalam Bahasa Indonesia:
kategori masalahnya (misalnya spam, kata kasar, pelecehan, NSFW, penipuan, atau tidak jelas melanggar) dan seberapa serius menurutmu (rendah/sedang/tinggi).
Jangan mengambil keputusan untuk moderator.`;

const pending = new Map(); // `${reporterId}:${messageId}` -> { message, at }
const alreadyReported = new Map(); // `${reporterId}:${messageId}` -> timestamp (forgotten after a day)
setInterval(() => {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  for (const [key, at] of alreadyReported) if (at < dayAgo) alreadyReported.delete(key);
}, 60 * 60 * 1000).unref();

async function handleReportCommand(interaction) {
  const message = interaction.targetMessage;

  if (message.author.id === interaction.user.id) {
    await interaction.reply({ content: 'Kamu tidak bisa melaporkan pesanmu sendiri 😄', flags: MessageFlags.Ephemeral });
    return;
  }
  const key = `${interaction.user.id}:${message.id}`;
  if (alreadyReported.has(key)) {
    await interaction.reply({ content: 'Kamu sudah melaporkan pesan ini. Mod akan mengeceknya.', flags: MessageFlags.Ephemeral });
    return;
  }

  pending.set(key, { message, at: Date.now() });
  for (const [k, v] of pending) if (Date.now() - v.at > PENDING_TTL_MS) pending.delete(k);

  const modal = new ModalBuilder()
    .setCustomId(`report:${message.id}`)
    .setTitle('Laporkan pesan ke mod')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('reason')
        .setLabel('Kenapa pesan ini dilaporkan? (opsional)')
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(500)
        .setRequired(false),
    ));
  await interaction.showModal(modal);
}

async function summarize(message, reason) {
  try {
    return await generateText({
      system: SUMMARY_SYSTEM_PROMPT,
      content: `Pesan yang dilaporkan:\n${describeMessage(message, 1500) || '(kosong)'}\n\nAlasan pelapor: ${reason || '(tidak diisi)'}`,
      maxTokens: 2048,
    });
  } catch (error) {
    logApiError('report summary', error);
    return null;
  }
}

async function handleReportModal(interaction) {
  const messageId = interaction.customId.split(':')[1];
  const key = `${interaction.user.id}:${messageId}`;
  const entry = pending.get(key);
  pending.delete(key);

  if (!entry) {
    await interaction.reply({ content: 'Laporannya kedaluwarsa, coba klik kanan pesannya lagi ya.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { message } = entry;
  const reason = interaction.fields.getTextInputValue('reason')?.trim() || null;

  const modChannel = getGuildChannel(interaction.client, interaction.guildId, 'modChannelId');
  if (!modChannel) {
    await interaction.editReply('Maaf, channel mod belum diatur di server ini (admin bisa atur di `/pengaturan`). Kabari admin langsung ya.');
    return;
  }

  const summary = await summarize(message, reason);
  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle('🚩 Laporan pesan')
    .setURL(message.url)
    .addFields(
      { name: 'Dilaporkan', value: `<@${message.author.id}> (${getAuthorName(message)})`, inline: true },
      { name: 'Pelapor', value: `<@${interaction.user.id}> (${getDisplayName(interaction.member, interaction.user)})`, inline: true },
      { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
      { name: 'Pesan', value: truncate(describeMessage(message, 1000) || '(kosong)', 1024) },
      { name: 'Alasan', value: reason ?? '(tidak diisi)' },
    )
    .setTimestamp(message.createdAt)
    .setFooter({ text: 'Klik judul untuk lompat ke pesannya' });
  if (summary) embed.addFields({ name: '🤖 Ringkasan AI', value: truncate(summary, 1024) });

  try {
    await modChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    console.error('Report: failed to post to mod channel:', error.message);
    await interaction.editReply('Maaf, laporan gagal dikirim. Kabari admin langsung ya.');
    return;
  }

  alreadyReported.set(key, Date.now());
  await interaction.editReply('🚩 Makasih, laporanmu sudah dikirim ke mod. Yang melapor hanya terlihat oleh mod.');
}

module.exports = { REPORT_COMMAND, handleReportCommand, handleReportModal };
