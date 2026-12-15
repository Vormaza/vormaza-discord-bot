// Moderation tools for mods:
// /warn   — warnings with a DM to the member; 3 active warnings (last 30 days) mean an automatic timeout,
//           longer for each one after that. Everything is logged in the mod channel.
// /bersihkan — delete one member's messages from the last N minutes, in this channel or in every channel.
const { EmbedBuilder, MessageFlags, PermissionFlagsBits, SnowflakeUtil } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getGuildChannel } = require('../guildSettings');
const { getDisplayName, truncate } = require('../utils');

const DAY_MS = 24 * 60 * 60 * 1000;
const WARN_ACTIVE_MS = 30 * DAY_MS; // a warning stops counting after this
const WARN_KEEP_MS = 365 * DAY_MS; // history kept for /warn lihat
const WARN_COLOR = 0xfee75c;

// Timeout by number of active warnings (3 → 1 hour, 4 → 1 day, 5 or more → 7 days)
function timeoutFor(activeCount) {
  if (activeCount >= 5) return { ms: 7 * DAY_MS, label: '7 hari' };
  if (activeCount === 4) return { ms: DAY_MS, label: '1 hari' };
  if (activeCount === 3) return { ms: 60 * 60 * 1000, label: '1 jam' };
  return null;
}

// Per server: { users: { [userId]: [{ id, reason, by, at }] } }
const store = createGuildStore('warnings.json', () => ({ users: {} }));

function warningsOf(guildId, userId, now = Date.now()) {
  const data = store.get(guildId);
  const list = (data.users[userId] ?? []).filter((w) => now - w.at < WARN_KEEP_MS);
  if (list.length) data.users[userId] = list;
  else delete data.users[userId];
  return list;
}

const activeCount = (list, now = Date.now()) => list.filter((w) => now - w.at < WARN_ACTIVE_MS).length;

async function logToMods(client, guildId, embed) {
  const channel = getGuildChannel(client, guildId, 'modChannelId');
  if (!channel) return false;
  return channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).then(() => true).catch(() => false);
}

// The mod must outrank the member (the server owner always can); nobody warns bots, themselves, or the owner
function cannotAct(interaction, target, member) {
  if (target.bot) return 'Bot tidak bisa diberi peringatan.';
  if (target.id === interaction.user.id) return 'Kamu tidak bisa memberi peringatan ke dirimu sendiri.';
  if (target.id === interaction.guild.ownerId) return 'Pemilik server tidak bisa diberi peringatan.';
  if (!member) return 'Member itu sudah tidak ada di server ini.';
  const isOwner = interaction.user.id === interaction.guild.ownerId;
  if (!isOwner && member.roles.highest.position >= interaction.member.roles.highest.position) {
    return 'Role member itu setara atau lebih tinggi dari role kamu, jadi kamu tidak bisa memberinya peringatan.';
  }
  return null;
}

async function handleWarnGive(interaction) {
  const target = interaction.options.getUser('member');
  const reason = truncate(interaction.options.getString('alasan').trim(), 300);
  const member = await interaction.guild.members.fetch(target.id).catch(() => null);
  const problem = cannotAct(interaction, target, member);
  if (problem) {
    await interaction.reply({ content: problem, flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const now = Date.now();
  const list = warningsOf(interaction.guildId, target.id, now);
  list.push({ id: SnowflakeUtil.generate().toString(), reason, by: interaction.user.id, at: now });
  store.get(interaction.guildId).users[target.id] = list;
  await store.save(interaction.guildId);
  const active = activeCount(list, now);

  // Timeout once the active warnings reach 3
  const punishment = timeoutFor(active);
  let timeoutResult = null;
  if (punishment) {
    if (!member.moderatable) {
      timeoutResult = `⚠️ Timeout ${punishment.label} **gagal**: role-ku harus di atas role member itu dan butuh izin Timeout Members.`;
    } else {
      const ok = await member.timeout(punishment.ms, truncate(`Peringatan ke-${active}: ${reason}`, 500)).then(() => true).catch(() => false);
      timeoutResult = ok ? `🔇 Otomatis di-timeout **${punishment.label}**.` : `⚠️ Timeout ${punishment.label} gagal dipasang.`;
    }
  }

  const dmEmbed = new EmbedBuilder()
    .setColor(WARN_COLOR)
    .setTitle(`⚠️ Kamu dapat peringatan di ${truncate(interaction.guild.name, 200)}`)
    .addFields(
      { name: 'Alasan', value: reason },
      { name: 'Peringatan aktif', value: `${active} dari 3${punishment && timeoutResult?.startsWith('🔇') ? ` · kamu di-timeout ${punishment.label}` : ''}` },
    )
    .setFooter({ text: 'Peringatan hangus setelah 30 hari. Kalau ada pertanyaan, hubungi mod server.' });
  const dmSent = await target.send({ embeds: [dmEmbed] }).then(() => true).catch(() => false);

  const logged = await logToMods(interaction.client, interaction.guildId, new EmbedBuilder()
    .setColor(WARN_COLOR)
    .setTitle('⚠️ Peringatan diberikan')
    .addFields(
      { name: 'Member', value: `<@${target.id}> (${getDisplayName(member, target)})`, inline: true },
      { name: 'Oleh', value: `<@${interaction.user.id}>`, inline: true },
      { name: 'Aktif', value: `${active}/3`, inline: true },
      { name: 'Alasan', value: reason },
      ...(timeoutResult ? [{ name: 'Tindakan', value: timeoutResult }] : []),
    )
    .setFooter({ text: dmSent ? 'Member sudah diberi tahu lewat DM' : 'DM ke member gagal (DM-nya tertutup)' })
    .setTimestamp(now));

  await interaction.editReply([
    `⚠️ Peringatan untuk <@${target.id}> tercatat (**${active}/3** aktif).`,
    timeoutResult,
    dmSent ? '📩 Member sudah diberi tahu lewat DM.' : '📭 DM ke member gagal (DM-nya tertutup).',
    logged ? null : '-# Channel mod belum diatur, jadi tidak ada log. Atur di `/pengaturan channel`.',
  ].filter(Boolean).join('\n'));
}

async function handleWarnList(interaction) {
  const target = interaction.options.getUser('member');
  const now = Date.now();
  const list = warningsOf(interaction.guildId, target.id, now);
  if (!list.length) {
    await interaction.reply({ content: `<@${target.id}> belum pernah dapat peringatan. 👍`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    return;
  }
  const lines = list.map((w, i) => {
    const expired = now - w.at >= WARN_ACTIVE_MS;
    return `\`${i + 1}.\` ${expired ? '~~' : ''}${truncate(w.reason, 150)}${expired ? '~~ (hangus)' : ''}\n-# <t:${Math.floor(w.at / 1000)}:R> oleh <@${w.by}>`;
  });
  await interaction.reply({
    embeds: [new EmbedBuilder()
      .setColor(WARN_COLOR)
      .setTitle(`⚠️ Peringatan untuk ${truncate(target.username, 100)}`)
      .setDescription(truncate(lines.join('\n'), 4000))
      .setFooter({ text: `Aktif: ${activeCount(list, now)}/3 • hangus setelah 30 hari • hapus pakai /warn hapus` })],
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

async function handleWarnRemove(interaction) {
  const target = interaction.options.getUser('member');
  const index = interaction.options.getInteger('nomor') - 1;
  const list = warningsOf(interaction.guildId, target.id);
  const [removed] = list.splice(index, 1);
  if (!removed) {
    await interaction.reply({ content: 'Nomor itu tidak ada. Cek dulu pakai `/warn lihat`.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (list.length) store.get(interaction.guildId).users[target.id] = list;
  else delete store.get(interaction.guildId).users[target.id];
  await store.save(interaction.guildId);
  await logToMods(interaction.client, interaction.guildId, new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle('🗑️ Peringatan dihapus')
    .addFields(
      { name: 'Member', value: `<@${target.id}>`, inline: true },
      { name: 'Oleh', value: `<@${interaction.user.id}>`, inline: true },
      { name: 'Peringatan', value: truncate(removed.reason, 1024) },
    )
    .setTimestamp());
  await interaction.reply({
    content: `🗑️ Peringatan nomor ${index + 1} untuk <@${target.id}> dihapus. Sisa aktif: **${activeCount(list)}/3**.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

async function handleWarn(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === 'beri') return handleWarnGive(interaction);
  if (sub === 'lihat') return handleWarnList(interaction);
  if (sub === 'hapus') return handleWarnRemove(interaction);
  return undefined;
}

// ── /bersihkan ────────────────────────────────────────────

const PURGE_WINDOWS = [
  { name: '15 menit terakhir', value: 15 },
  { name: '1 jam terakhir', value: 60 },
  { name: '6 jam terakhir', value: 360 },
  { name: '24 jam terakhir', value: 1440 },
  { name: '3 hari terakhir', value: 4320 },
  { name: '7 hari terakhir', value: 10080 },
];
const MAX_PAGES_PER_CHANNEL = 30; // 3,000 messages read per channel at most
const purging = new Set(); // guildIds with a purge running

const windowLabel = (minutes) => PURGE_WINDOWS.find((w) => w.value === minutes)?.name ?? `${minutes} menit terakhir`;

// Channels to search: this one, or every text channel and active thread with a message since the cutoff
async function purgeTargets(interaction, everywhere, cutoff) {
  if (!everywhere) return [interaction.channel];
  const guild = interaction.guild;
  const threads = await guild.channels.fetchActiveThreads().then((r) => [...r.threads.values()]).catch(() => []);
  const all = [...guild.channels.cache.values(), ...threads];
  const seen = new Set();
  return all.filter((channel) => {
    if (!channel?.isTextBased?.() || seen.has(channel.id)) return false;
    seen.add(channel.id);
    // A channel with nothing newer than the cutoff can be skipped without reading it
    if (!channel.lastMessageId) return false;
    return SnowflakeUtil.timestampFrom(channel.lastMessageId) >= cutoff;
  });
}

// Deletes the member's messages newer than `cutoff` in one channel: { deleted, capped }
async function purgeChannel(channel, userId, cutoff) {
  const ids = [];
  let before;
  let capped = false;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES_PER_CHANNEL) {
      capped = true;
      break;
    }
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    let reachedCutoff = false;
    for (const message of batch.values()) {
      if (message.createdTimestamp < cutoff) {
        reachedCutoff = true;
        continue;
      }
      if (message.author.id === userId) ids.push(message.id);
    }
    if (reachedCutoff || batch.size < 100) break;
    before = batch.last().id;
  }
  let deleted = 0;
  require('./messageLog').skipDeletes(ids); // /bersihkan logs its own summary
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    // bulkDelete takes 2-100 messages under 14 days old (the window is at most 7 days)
    const result = chunk.length === 1
      ? await channel.messages.delete(chunk[0]).then(() => 1).catch(() => 0)
      : await channel.bulkDelete(chunk, true).then((r) => r.size).catch(() => 0);
    deleted += result;
  }
  return { deleted, capped };
}

async function handleBersihkan(interaction) {
  const target = interaction.options.getUser('member');
  const minutes = interaction.options.getInteger('waktu');
  const everywhere = interaction.options.getString('lingkup') === 'semua';
  if (purging.has(interaction.guildId)) {
    await interaction.reply({ content: 'Masih ada pembersihan lain yang berjalan di server ini, tunggu selesai dulu ya.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!everywhere && !interaction.channel?.isTextBased?.()) {
    await interaction.reply({ content: 'Channel ini tidak bisa dibersihkan.', flags: MessageFlags.Ephemeral });
    return;
  }
  purging.add(interaction.guildId);
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const cutoff = Date.now() - minutes * 60 * 1000;
    const me = interaction.guild.members.me;
    const channels = await purgeTargets(interaction, everywhere, cutoff);
    const perChannel = [];
    let skipped = 0;
    let capped = false;
    let lastProgress = Date.now();
    for (const [i, channel] of channels.entries()) {
      // Both the bot and the mod need to be allowed to manage messages in that channel
      const botOk = channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages]);
      const modOk = channel.permissionsFor(interaction.member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageMessages]);
      if (!botOk || !modOk) {
        skipped++;
        continue;
      }
      const result = await purgeChannel(channel, target.id, cutoff).catch((error) => {
        console.error(`[bersihkan] ${channel.id}:`, error.message);
        skipped++;
        return { deleted: 0, capped: false };
      });
      if (result.deleted) perChannel.push({ channel, deleted: result.deleted });
      capped ||= result.capped;
      if (channels.length > 3 && Date.now() - lastProgress > 3000) {
        lastProgress = Date.now();
        await interaction.editReply(`🧹 Lagi membersihkan… (${i + 1}/${channels.length} channel)`).catch(() => {});
      }
    }

    const total = perChannel.reduce((sum, c) => sum + c.deleted, 0);
    const scope = everywhere ? 'semua channel' : `<#${interaction.channelId}>`;
    const breakdown = perChannel
      .sort((a, b) => b.deleted - a.deleted)
      .slice(0, 10)
      .map((c) => `<#${c.channel.id}>: ${c.deleted}`)
      .join('\n');
    const notes = [
      skipped ? `-# ${skipped} channel dilewati karena aku atau kamu tidak punya izin Manage Messages di sana.` : null,
      capped ? '-# Di channel yang sangat ramai aku cuma membaca 3.000 pesan terakhir; jalankan lagi kalau masih ada yang tersisa.' : null,
    ].filter(Boolean);

    await interaction.editReply({
      content: [
        total
          ? `🧹 Terhapus **${total} pesan** dari <@${target.id}> (${windowLabel(minutes)}) di ${scope}.`
          : `Tidak ada pesan dari <@${target.id}> dalam ${windowLabel(minutes)} di ${scope}.`,
        everywhere && perChannel.length > 1 ? breakdown : null,
        ...notes,
      ].filter(Boolean).join('\n'),
      allowedMentions: { parse: [] },
    });

    if (total) {
      await logToMods(interaction.client, interaction.guildId, new EmbedBuilder()
        .setColor(0xed4245)
        .setTitle('🧹 Pesan member dibersihkan')
        .addFields(
          { name: 'Member', value: `<@${target.id}> (${truncate(target.username, 80)})`, inline: true },
          { name: 'Oleh', value: `<@${interaction.user.id}>`, inline: true },
          { name: 'Jumlah', value: `${total} pesan`, inline: true },
          { name: 'Rentang', value: `${windowLabel(minutes)} di ${scope}` },
          ...(breakdown ? [{ name: 'Per channel', value: truncate(breakdown, 1024) }] : []),
        )
        .setTimestamp());
    }
  } finally {
    purging.delete(interaction.guildId);
  }
}

module.exports = { handleWarn, handleBersihkan, PURGE_WINDOWS, timeoutFor, activeCount, purgeChannel };
