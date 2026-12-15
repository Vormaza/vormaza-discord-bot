// /kunci and /buka: an emergency lock for a raid or a fight. Members can't send messages, create threads,
// or post in forums until a mod runs /buka (or the chosen time runs out); mods keep talking.
// Every permission the lock touches is saved first and put back exactly as it was on unlock.
const { ChannelType, EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getGuildChannel } = require('../guildSettings');
const { getDisplayName, truncate } = require('../utils');

const FLAGS = ['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads'];
const STAFF_FLAGS = ['SendMessages', 'SendMessagesInThreads'];
const STAFF_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ModerateMembers,
];
const LOCKABLE_TYPES = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
  ChannelType.GuildMedia,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
];
const NOTICE_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const LOCK_COLOR = 0xed4245;
const UNLOCK_COLOR = 0x57f287;
const TICK_MS = 30 * 1000;

const LOCK_DURATIONS = [
  { name: '10 menit', value: 10 },
  { name: '30 menit', value: 30 },
  { name: '1 jam', value: 60 },
  { name: '3 jam', value: 180 },
  { name: '6 jam', value: 360 },
  { name: '24 jam', value: 1440 },
];

// guildId -> { channels: { channelId: { at, by, reason, until, noticeId, overwrites: { targetId: { type, existed, prev } } } } }
const store = createGuildStore('lockdown.json', () => ({ channels: {} }));
const busy = new Set(); // guildIds with a lock/unlock running

const durationLabel = (minutes) => LOCK_DURATIONS.find((d) => d.value === minutes)?.name ?? `${minutes} menit`;

function isStaffRole(role) {
  if (role.id === role.guild.id) return false; // @everyone
  if (role.tags?.botId === role.client.user.id) return true; // the bot's own role
  return STAFF_PERMISSIONS.some((p) => role.permissions.has(p, false));
}

// Saved state of these flags on one overwrite: true (allowed), false (denied), null (not set)
function snapshot(overwrite, flags) {
  const prev = {};
  for (const flag of flags) {
    const bit = PermissionFlagsBits[flag];
    prev[flag] = overwrite?.allow.has(bit) ? true : overwrite?.deny.has(bit) ? false : null;
  }
  return prev;
}

// Can any non-staff role (or @everyone) send here right now? Channels that are already read-only are left alone.
function membersCanSend(channel, nonStaffRoles) {
  return nonStaffRoles.some((role) => {
    const perms = channel.permissionsFor(role);
    return perms?.has(PermissionFlagsBits.ViewChannel) && perms.has(PermissionFlagsBits.SendMessages);
  });
}

// What the lock changes in one channel: deny for @everyone and member roles that allow sending, allow for mods
function lockPlan(channel) {
  const roles = [...channel.guild.roles.cache.values()];
  const staff = roles.filter(isStaffRole);
  const nonStaff = roles.filter((r) => !isStaffRole(r));
  if (!membersCanSend(channel, nonStaff)) return null;

  const plan = [];
  const everyone = channel.guild.roles.everyone;
  plan.push({ id: everyone.id, value: false, flags: FLAGS });
  for (const overwrite of channel.permissionOverwrites.cache.values()) {
    if (overwrite.type !== 0 || overwrite.id === everyone.id) continue;
    const role = channel.guild.roles.cache.get(overwrite.id);
    if (!role || isStaffRole(role)) continue;
    const allowed = FLAGS.filter((f) => overwrite.allow.has(PermissionFlagsBits[f]));
    if (allowed.length) plan.push({ id: role.id, value: false, flags: allowed });
  }
  // Admins already bypass the lock; other staff roles get an explicit allow so mods can keep talking
  for (const role of staff) {
    if (role.permissions.has(PermissionFlagsBits.Administrator)) continue;
    if (!channel.permissionsFor(role)?.has(PermissionFlagsBits.ViewChannel)) continue;
    plan.push({ id: role.id, value: true, flags: STAFF_FLAGS });
  }
  return plan;
}

async function lockChannel(channel, { by, reason, until }) {
  const data = store.get(channel.guildId);
  if (data.channels[channel.id]) return 'already';
  const plan = lockPlan(channel);
  if (!plan) return 'skip';

  // Save first, so even a half-finished lock can be undone with /buka
  const overwrites = {};
  for (const step of plan) {
    const existing = channel.permissionOverwrites.cache.get(step.id);
    overwrites[step.id] = { type: 0, existed: Boolean(existing), prev: snapshot(existing, step.flags) };
  }
  data.channels[channel.id] = { at: Date.now(), by, reason, until, noticeId: null, overwrites };
  await store.save(channel.guildId);

  const auditReason = truncate(`/kunci oleh ${by}${reason ? `: ${reason}` : ''}`, 500);
  for (const step of plan) {
    const values = Object.fromEntries(step.flags.map((f) => [f, step.value]));
    await channel.permissionOverwrites.edit(step.id, values, { type: 0, reason: auditReason });
  }

  if (NOTICE_TYPES.includes(channel.type)) {
    const lines = [
      '🔒 **Channel ini dikunci sementara oleh mod.**',
      reason && `Alasan: ${reason}`,
      `-# ${until ? `Dibuka otomatis <t:${Math.floor(until / 1000)}:R>` : 'Dibuka lagi setelah mod menjalankan /buka'}`,
    ].filter(Boolean);
    const notice = await channel.send({ content: lines.join('\n'), allowedMentions: { parse: [] } }).catch(() => null);
    if (notice) {
      data.channels[channel.id].noticeId = notice.id;
      await store.save(channel.guildId);
    }
  }
  return 'locked';
}

async function unlockChannel(guild, channelId) {
  const data = store.get(guild.id);
  const saved = data.channels[channelId];
  if (!saved) return 'not-locked';
  const channel = guild.channels.cache.get(channelId);

  if (channel) {
    for (const [targetId, { type, existed, prev }] of Object.entries(saved.overwrites)) {
      try {
        await channel.permissionOverwrites.edit(targetId, prev, { type, reason: '/buka' });
        const now = channel.permissionOverwrites.cache.get(targetId);
        // The lock created this overwrite: remove it again once it's empty
        if (!existed && now && now.allow.bitfield === 0n && now.deny.bitfield === 0n) {
          await channel.permissionOverwrites.delete(targetId, '/buka');
        }
      } catch (error) {
        if (error.code !== 10011 && error.code !== 10009) throw error; // role or member gone: nothing to restore
      }
    }
    if (saved.noticeId) {
      await channel.messages.edit(saved.noticeId, { content: '🔓 **Channel sudah dibuka lagi.** Silakan ngobrol seperti biasa.' }).catch(() => {});
    }
  }
  delete data.channels[channelId];
  await store.save(guild.id);
  return 'unlocked';
}

function lockedIds(guildId) {
  return Object.keys(store.get(guildId).channels);
}

// The channel a command was used in (a thread's lock lives on its parent)
function targetChannel(interaction) {
  const channel = interaction.channel;
  return channel?.isThread?.() ? channel.parent : channel;
}

function botCanLock(guild) {
  return guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles);
}

async function logToMods(interaction, embed) {
  const modChannel = getGuildChannel(interaction.client, interaction.guildId, 'modChannelId');
  if (modChannel && modChannel.id !== interaction.channelId) {
    await modChannel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
  }
}

async function handleKunci(interaction) {
  const { guild } = interaction;
  if (!botCanLock(guild)) {
    await interaction.reply({ content: '⚠️ Aku butuh izin **Manage Roles** untuk mengunci channel.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (busy.has(guild.id)) {
    await interaction.reply({ content: '⏳ Masih ada /kunci atau /buka yang berjalan. Tunggu sebentar ya.', flags: MessageFlags.Ephemeral });
    return;
  }
  const everywhere = interaction.options.getString('lingkup') === 'semua';
  const minutes = interaction.options.getInteger('durasi');
  const reason = interaction.options.getString('alasan');
  const until = minutes ? Date.now() + minutes * 60 * 1000 : null;
  const by = getDisplayName(interaction.member ?? interaction.user);

  const here = targetChannel(interaction);
  const channels = everywhere
    ? [...guild.channels.cache.values()].filter((c) => LOCKABLE_TYPES.includes(c.type))
    : [here].filter(Boolean);
  const me = guild.members.me;
  const usable = channels.filter((c) => c.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageRoles]));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  busy.add(guild.id);
  const result = { locked: [], already: 0, skip: 0, failed: [] };
  try {
    for (const channel of usable) {
      try {
        const outcome = await lockChannel(channel, { by, reason, until });
        if (outcome === 'locked') result.locked.push(channel.id);
        else result[outcome] += 1;
      } catch (error) {
        console.error(`Lock failed in #${channel.name}:`, error.message);
        result.failed.push(channel.id);
      }
    }
  } finally {
    busy.delete(guild.id);
  }

  const noAccess = channels.length - usable.length;
  const lines = [
    result.locked.length
      ? `🔒 **${result.locked.length} channel** dikunci${everywhere ? '' : `: <#${result.locked[0]}>`}. Member tidak bisa kirim pesan, mod tetap bisa.`
      : '🔒 Tidak ada channel yang baru dikunci.',
    until ? `⏲️ Dibuka otomatis <t:${Math.floor(until / 1000)}:R> (${durationLabel(minutes)}).` : '🔓 Buka lagi dengan `/buka`.',
    result.already && `-# ${result.already} channel memang sudah terkunci.`,
    result.skip && `-# ${result.skip} channel dilewati karena member memang tidak bisa kirim pesan di sana.`,
    noAccess && `-# ${noAccess} channel dilewati karena aku tidak punya izin Manage Roles di sana.`,
    result.failed.length && `⚠️ Gagal mengunci ${result.failed.map((id) => `<#${id}>`).join(', ')}. Pakai \`/buka\` untuk mengembalikan yang sempat berubah.`,
  ].filter(Boolean);
  await interaction.editReply(truncate(lines.join('\n'), 1900));

  if (result.locked.length) {
    await logToMods(interaction, new EmbedBuilder()
      .setColor(LOCK_COLOR)
      .setTitle('🔒 Channel dikunci')
      .setDescription(truncate(result.locked.map((id) => `<#${id}>`).join(' '), 3000))
      .addFields(
        { name: 'Oleh', value: `<@${interaction.user.id}>`, inline: true },
        { name: 'Sampai', value: until ? `<t:${Math.floor(until / 1000)}:R>` : 'Sampai /buka', inline: true },
        { name: 'Alasan', value: reason ? truncate(reason, 1000) : '—' },
      )
      .setTimestamp());
  }
}

async function handleBuka(interaction) {
  const { guild } = interaction;
  const everywhere = interaction.options.getString('lingkup') === 'semua';
  const here = targetChannel(interaction);
  const ids = everywhere ? lockedIds(guild.id) : [here?.id].filter((id) => id && lockedIds(guild.id).includes(id));

  if (!ids.length) {
    const others = lockedIds(guild.id).length;
    await interaction.reply({
      content: everywhere || !others
        ? '🔓 Tidak ada channel yang sedang dikunci.'
        : `🔓 Channel ini tidak dikunci. Ada ${others} channel lain yang terkunci: pakai \`/buka lingkup:Semua channel\`.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (busy.has(guild.id)) {
    await interaction.reply({ content: '⏳ Masih ada /kunci atau /buka yang berjalan. Tunggu sebentar ya.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { opened, failed } = await unlockMany(guild, ids);
  const lines = [
    `🔓 **${opened.length} channel** dibuka lagi${everywhere ? '' : `: <#${ids[0]}>`}. Izinnya kembali seperti sebelum dikunci.`,
    failed.length && `⚠️ Gagal membuka ${failed.map((id) => `<#${id}>`).join(', ')}. Coba \`/buka\` lagi.`,
  ].filter(Boolean);
  await interaction.editReply(truncate(lines.join('\n'), 1900));

  if (opened.length) {
    await logToMods(interaction, new EmbedBuilder()
      .setColor(UNLOCK_COLOR)
      .setTitle('🔓 Channel dibuka')
      .setDescription(truncate(opened.map((id) => `<#${id}>`).join(' '), 3000))
      .addFields({ name: 'Oleh', value: `<@${interaction.user.id}>`, inline: true })
      .setTimestamp());
  }
}

async function unlockMany(guild, ids) {
  busy.add(guild.id);
  const opened = [];
  const failed = [];
  try {
    for (const id of ids) {
      try {
        await unlockChannel(guild, id);
        opened.push(id);
      } catch (error) {
        console.error(`Unlock failed in ${id}:`, error.message);
        failed.push(id);
      }
    }
  } finally {
    busy.delete(guild.id);
  }
  return { opened, failed };
}

// Locks with a time limit open on their own (also after a restart)
async function checkExpired(client) {
  for (const guild of client.guilds.cache.values()) {
    if (busy.has(guild.id)) continue;
    const due = Object.entries(store.get(guild.id).channels)
      .filter(([, lock]) => lock.until && lock.until <= Date.now())
      .map(([id]) => id);
    if (!due.length) continue;
    const { opened } = await unlockMany(guild, due);
    if (!opened.length) continue;
    console.log(`🔓 Auto-unlocked ${opened.length} channel(s) in ${guild.name}`);
    const modChannel = getGuildChannel(client, guild.id, 'modChannelId');
    await modChannel?.send({
      embeds: [new EmbedBuilder()
        .setColor(UNLOCK_COLOR)
        .setTitle('🔓 Channel dibuka otomatis')
        .setDescription(truncate(opened.map((id) => `<#${id}>`).join(' '), 3000))
        .setFooter({ text: 'Waktu kunci sudah habis' })
        .setTimestamp()],
      allowedMentions: { parse: [] },
    }).catch(() => {});
  }
}

function startLockdown(client) {
  setInterval(() => checkExpired(client).catch((error) => console.error('Lockdown timer failed:', error.message)), TICK_MS);
  checkExpired(client).catch((error) => console.error('Lockdown timer failed:', error.message));
}

module.exports = {
  handleKunci,
  handleBuka,
  startLockdown,
  LOCK_DURATIONS,
  // exported for testing
  lockChannel,
  unlockChannel,
  lockPlan,
  isStaffRole,
  checkExpired,
};
