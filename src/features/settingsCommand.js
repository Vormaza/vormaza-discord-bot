// /pengaturan (admins): which channel/role this server uses for announcements, reports, minigames, etc.
// Settings only affect the server they were set in.
const { EmbedBuilder, MessageFlags, ChannelType } = require('discord.js');
const { getSettings, setSetting, CHANNEL_SETTINGS, ROLE_SETTINGS } = require('../guildSettings');
const { refreshServerInfo } = require('./serverInfo');

const CHANNEL_CHOICES = Object.entries(CHANNEL_SETTINGS).map(([value, name]) => ({ name, value }));
const ROLE_CHOICES = Object.entries(ROLE_SETTINGS).map(([value, name]) => ({ name, value }));
const TEXT_CHANNEL_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

async function handleView(interaction) {
  const settings = getSettings(interaction.guildId);
  const line = (key, label, format) => `**${label}**\n${settings[key] ? format(settings[key]) : '— belum diatur'}`;
  const lines = [
    ...Object.entries(CHANNEL_SETTINGS).map(([key, label]) => line(key, label, (id) => `<#${id}>`)),
    ...Object.entries(ROLE_SETTINGS).map(([key, label]) => line(key, label, (id) => `<@&${id}>`)),
  ];
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`⚙️ Pengaturan ChatVM — ${interaction.guild.name}`)
    .setDescription(lines.join('\n\n'))
    .setFooter({ text: 'Fitur yang mengirim pesan otomatis hanya jalan kalau channel-nya sudah diatur. Data tiap server terpisah.' });
  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

async function handleChannel(interaction) {
  const key = interaction.options.getString('jenis');
  const channel = interaction.options.getChannel('channel');
  if (channel && !TEXT_CHANNEL_TYPES.includes(channel.type)) {
    await interaction.reply({ content: 'Pilih channel teks ya.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (channel && !channel.permissionsFor(interaction.guild.members.me)?.has(['ViewChannel', 'SendMessages'])) {
    await interaction.reply({ content: `Aku belum bisa melihat atau mengirim pesan di ${channel}. Tambahkan izinnya dulu ya.`, flags: MessageFlags.Ephemeral });
    return;
  }
  await setSetting(interaction.guildId, key, channel?.id ?? null);
  if (key === 'rulesChannelId') refreshServerInfo(interaction.client).catch(() => {});
  await interaction.reply({
    content: channel ? `✅ **${CHANNEL_SETTINGS[key]}** sekarang ${channel}.` : `🗑️ **${CHANNEL_SETTINGS[key]}** dikosongkan.`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleRole(interaction) {
  const key = interaction.options.getString('jenis');
  const role = interaction.options.getRole('role');
  await setSetting(interaction.guildId, key, role?.id ?? null);
  await interaction.reply({
    content: role ? `✅ **${ROLE_SETTINGS[key]}** sekarang ${role}.` : `🗑️ **${ROLE_SETTINGS[key]}** dikosongkan.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

async function handlePengaturan(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === 'lihat') return handleView(interaction);
  if (sub === 'channel') return handleChannel(interaction);
  if (sub === 'role') return handleRole(interaction);
  return undefined;
}

module.exports = { handlePengaturan, CHANNEL_CHOICES, ROLE_CHOICES };
