// /pengaturan (admins): which channel/role this server uses for announcements, reports, minigames, etc.
// Settings only affect the server they were set in.
const { EmbedBuilder, MessageFlags, ChannelType, PermissionFlagsBits } = require('discord.js');
const { OWNER_ID } = require('../config');
const { getSettings, setSetting, CHANNEL_SETTINGS, ROLE_SETTINGS } = require('../guildSettings');
const { refreshServerInfo } = require('./serverInfo');

const CHANNEL_CHOICES = Object.entries(CHANNEL_SETTINGS).map(([value, name]) => ({ name, value }));
const ROLE_CHOICES = Object.entries(ROLE_SETTINGS).map(([value, name]) => ({ name, value }));
const TEXT_CHANNEL_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

// The reply is deferred (ephemeral) before any handler runs, so every answer edits it
function send(interaction, { flags, ...payload }) {
  return interaction.editReply(payload);
}

async function handleView(interaction) {
  const settings = { ...getSettings(interaction.guildId) };
  // YoiGan's forum is found by name until an admin sets one: show what is really used
  settings.forumChannelId = require('./forumHelper').forumChannelId(interaction.guild);
  const line = (key, label, format) => `**${label}**\n${settings[key] ? format(settings[key]) : '— belum diatur / dimatikan'}`;
  const lines = [
    ...Object.entries(CHANNEL_SETTINGS).map(([key, label]) => line(key, label, (id) => `<#${id}>`)),
    ...Object.entries(ROLE_SETTINGS).map(([key, label]) => line(key, label, (id) => `<@&${id}>`)),
    ...Object.values(FEATURES).map((f) => `**${f.label}** (\`/pengaturan fitur\`)\n${require(f.module).isEnabled(interaction.guildId) ? 'Nyala' : 'Mati'}`),
  ];
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`⚙️ Pengaturan ChatVM — ${interaction.guild.name}`)
    .setDescription(lines.join('\n\n'))
    .setFooter({ text: 'Fitur yang mengirim pesan otomatis hanya jalan kalau channel-nya sudah diatur. Data tiap server terpisah.' });
  await send(interaction, { embeds: [embed], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

async function handleChannel(interaction) {
  const key = interaction.options.getString('jenis');
  const channel = interaction.options.getChannel('channel');
  if (channel && key === 'forumChannelId' && channel.type !== ChannelType.GuildForum) {
    await send(interaction, { content: 'Pilih channel forum ya.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (channel && key !== 'forumChannelId' && !TEXT_CHANNEL_TYPES.includes(channel.type)) {
    await send(interaction, { content: 'Pilih channel teks ya.', flags: MessageFlags.Ephemeral });
    return;
  }
  // The rules channel is read by the AI and quoted in public replies, so it must be public itself
  if (channel && key === 'rulesChannelId'
    && !channel.permissionsFor(interaction.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)) {
    await send(interaction, { content: 'Channel rules harus bisa dilihat semua member (@everyone), karena isinya dipakai AI untuk menjawab di depan umum.', flags: MessageFlags.Ephemeral });
    return;
  }
  // In a forum the bot replies inside posts, so it needs "send in threads" rather than "create posts"
  const needed = key === 'forumChannelId'
    ? ['ViewChannel', 'SendMessagesInThreads', 'ReadMessageHistory']
    : ['ViewChannel', 'SendMessages'];
  if (channel && !channel.permissionsFor(interaction.guild.members.me)?.has(needed)) {
    await send(interaction, { content: `Aku belum bisa melihat atau mengirim pesan di ${channel}. Tambahkan izinnya dulu ya.`, flags: MessageFlags.Ephemeral });
    return;
  }
  await setSetting(interaction.guildId, key, channel?.id ?? null);
  if (key === 'rulesChannelId') refreshServerInfo(interaction.client).catch(() => {});
  await send(interaction, {
    content: channel ? `✅ **${CHANNEL_SETTINGS[key]}** sekarang ${channel}.` : `🗑️ **${CHANNEL_SETTINGS[key]}** dimatikan. Atur lagi channel-nya untuk menyalakan.`,
    flags: MessageFlags.Ephemeral,
  });
}

// Why a role can't be used, or null if it's fine
async function roleProblem(interaction, key, role) {
  const { guild } = interaction;
  if (role.id === guild.id) return 'Role @everyone tidak bisa dipakai.';
  if (role.managed) return 'Role milik bot/integrasi tidak bisa dipakai.';
  if (role.position >= guild.members.me.roles.highest.position) return 'Role itu ada di atas role bot, jadi bot tidak bisa membagikannya. Turunkan posisinya dulu.';
  const isTop = interaction.user.id === OWNER_ID || interaction.user.id === guild.ownerId;
  if (!isTop && role.position >= interaction.member.roles.highest.position) return 'Kamu hanya bisa memilih role yang posisinya di bawah role tertinggimu.';
  if (key === 'motwRoleId') {
    // The bot takes this role away from everyone else every Monday, so it must be a dedicated role
    await guild.members.fetch().catch(() => {});
    if (role.members.size > 1) return `Role ini dipegang ${role.members.size} member. Role Member of the Week dicabut dari semua orang selain pemenang tiap Senin, jadi pakai role khusus yang baru.`;
  }
  return null;
}

async function handleRole(interaction) {
  const key = interaction.options.getString('jenis');
  const role = interaction.options.getRole('role');
  const problem = role ? await roleProblem(interaction, key, role) : null;
  if (problem) {
    await send(interaction, { content: `⚠️ ${problem}`, flags: MessageFlags.Ephemeral });
    return;
  }
  await setSetting(interaction.guildId, key, role?.id ?? null);
  await send(interaction, {
    content: role ? `✅ **${ROLE_SETTINGS[key]}** sekarang ${role}.` : `🗑️ **${ROLE_SETTINGS[key]}** dimatikan.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

// On/off switches (currently only the voice log, which is on unless switched off)
// Features an admin can switch on/off: module, label, what it does when on
const FEATURES = {
  voiceLog: { module: './voiceLog', label: 'Log voice', on: 'Masuk, keluar, dan pindah voice dicatat di chat voice channel-nya.' },
  messageLog: { module: './messageLog', label: 'Log pesan', on: 'Pesan yang dihapus atau diedit dicatat di channel log pesan (atau channel mod).' },
  boostThanks: { module: './boosts', label: 'Terima kasih booster', on: 'Setiap ada yang boost server, aku mengucapkan terima kasih di channel umum.' },
  ramadan: { module: './ramadan', label: 'Pengingat Ramadan', on: 'Selama Ramadan ada pengingat sahur, imsak, dan buka puasa (jadwal Jabodetabek) di channel pengingat Ramadan atau channel umum.' },
};

async function handleFeature(interaction) {
  const on = interaction.options.getBoolean('nyala');
  const feature = FEATURES[interaction.options.getString('jenis')] ?? FEATURES.voiceLog;
  await require(feature.module).setEnabled(interaction.guildId, on);
  await send(interaction, {
    content: on ? `✅ **${feature.label}** nyala. ${feature.on}` : `🔕 **${feature.label}** dimatikan.`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handlePengaturan(interaction) {
  // Checked here too, not only through Discord's command permissions (an admin could widen those)
  const allowed = interaction.user.id === OWNER_ID || interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
  if (!allowed) {
    await interaction.reply({ content: 'Cuma admin (izin Manage Server) yang bisa mengubah pengaturan.', flags: MessageFlags.Ephemeral });
    return undefined;
  }
  // Some checks (like loading all members for the MOTW role) take a moment: answer "thinking" first
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const sub = interaction.options.getSubcommand();
  if (sub === 'lihat') return handleView(interaction);
  if (sub === 'channel') return handleChannel(interaction);
  if (sub === 'role') return handleRole(interaction);
  if (sub === 'fitur') return handleFeature(interaction);
  return undefined;
}

module.exports = { handlePengaturan, CHANNEL_CHOICES, ROLE_CHOICES };
