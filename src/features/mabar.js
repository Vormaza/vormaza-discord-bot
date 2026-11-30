// /mabar: find people to play with. Posts a card with Ikut / Keluar / Tutup buttons.
// Members are pinged when the group is full and again when the start time arrives.
// Per server (data/guilds/<id>/mabar.json) so buttons keep working after a restart.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { createGuildStore } = require('../storage');
const { allGuildIds } = require('../guildSettings');
const { truncate, getDisplayName } = require('../utils');
const { discordTime, MINUTE_MS, HOUR_MS, DAY_MS } = require('../time');

const DATA_FILE = 'mabar.json';
const TICK_MS = 30 * 1000;
const EXPIRE_AFTER_MS = 3 * HOUR_MS; // after the start time (or after posting, if no time)
const MAX_OPEN_PER_USER = 3;

// groups: { id: { id, hostId, game, slots, note, startAt, members[], channelId, messageId, createdAt, status, startPinged } }
const store = createGuildStore(DATA_FILE, () => ({ nextId: 1, groups: {} }));

function save(guildId) {
  return store.save(guildId).catch((error) => console.error('Error saving mabar:', error.message));
}

const isOpen = (group) => group.status === 'open' || group.status === 'full';

function buildEmbed(group) {
  const filled = group.members.length;
  const statusText = {
    open: `🟢 Cari ${group.slots - filled} orang lagi`,
    full: '✅ Tim lengkap!',
    closed: '🔒 Ditutup',
    expired: '⌛ Sudah lewat',
  }[group.status];

  const slots = Array.from({ length: group.slots }, (_, i) => (
    group.members[i] ? `${i + 1}. <@${group.members[i]}>${i === 0 ? ' 👑' : ''}` : `${i + 1}. —`
  ));

  const embed = new EmbedBuilder()
    .setColor(group.status === 'open' ? 0x57f287 : group.status === 'full' ? 0x5865f2 : 0x99aab5)
    .setTitle(`🎮 Mabar ${group.game}`)
    .addFields(
      { name: 'Waktu', value: group.startAt ? `${discordTime(group.startAt, 't')} (${discordTime(group.startAt, 'R')})` : 'Sekarang / kapan saja', inline: true },
      { name: 'Status', value: statusText, inline: true },
      { name: `Pemain (${filled}/${group.slots})`, value: slots.join('\n') },
    )
    .setFooter({ text: `Mabar #${group.id} • klik Ikut untuk gabung` });
  if (group.note) embed.setDescription(group.note);
  return embed;
}

function buildButtons(group) {
  const disabled = !isOpen(group);
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`mabar:join:${group.id}`).setLabel('Ikut').setEmoji('🙋').setStyle(ButtonStyle.Success)
      .setDisabled(disabled || group.status === 'full'),
    new ButtonBuilder().setCustomId(`mabar:leave:${group.id}`).setLabel('Keluar').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`mabar:close:${group.id}`).setLabel('Tutup').setStyle(ButtonStyle.Danger).setDisabled(disabled),
  )];
}

async function updateMessage(client, group) {
  const channel = await client.channels.fetch(group.channelId).catch(() => null);
  const message = await channel?.messages.fetch(group.messageId).catch(() => null);
  await message?.edit({ embeds: [buildEmbed(group)], components: buildButtons(group) }).catch(() => {});
  return channel;
}

async function handleMabar(interaction) {
  const { guildId } = interaction;
  const data = store.get(guildId);
  const open = Object.values(data.groups).filter((g) => g.hostId === interaction.user.id && isOpen(g));
  if (open.length >= MAX_OPEN_PER_USER) {
    await interaction.reply({ content: `Kamu masih punya ${open.length} ajakan mabar yang terbuka. Tutup salah satu dulu ya.`, flags: MessageFlags.Ephemeral });
    return;
  }

  const linkProblem = require('./guard').repostLinkProblem(`${interaction.options.getString('game')} ${interaction.options.getString('catatan') ?? ''}`);
  if (linkProblem) {
    await interaction.reply({ content: linkProblem, flags: MessageFlags.Ephemeral });
    return;
  }

  const timeText = interaction.options.getString('waktu')?.trim();
  let startAt = null;
  let deferred = false;
  if (timeText && !/^(sekarang|now)$/i.test(timeText)) {
    const { parseWhenSmart, needsAi } = require('../timeParse');
    // Everyday language goes through the AI: defer so Discord doesn't time out (the card is public)
    if (needsAi(timeText)) {
      await interaction.deferReply();
      deferred = true;
    }
    startAt = await parseWhenSmart(timeText);
    if (!startAt || startAt - Date.now() > DAY_MS || startAt < Date.now() - MINUTE_MS) {
      const content = 'Waktunya belum aku pahami (maksimal 24 jam lagi). Contoh: `20:00`, `30m`, `nanti malam jam 8`, atau `sekarang`.';
      if (deferred) {
        await interaction.editReply({ content });
        setTimeout(() => interaction.deleteReply().catch(() => {}), 15000);
      } else {
        await interaction.reply({ content, flags: MessageFlags.Ephemeral });
      }
      return;
    }
  }

  const group = {
    id: data.nextId++,
    hostId: interaction.user.id,
    game: truncate(interaction.options.getString('game').trim(), 80),
    slots: interaction.options.getInteger('jumlah'),
    note: truncate(interaction.options.getString('catatan')?.trim() ?? '', 300) || null,
    startAt,
    members: [interaction.user.id],
    channelId: interaction.channelId,
    messageId: null,
    createdAt: Date.now(),
    status: 'open',
    startPinged: false,
  };

  const payload = {
    content: `${interaction.user} ngajak mabar **${group.game}**!`,
    embeds: [buildEmbed(group)],
    components: buildButtons(group),
    allowedMentions: { parse: [] },
  };
  if (deferred) {
    const message = await interaction.editReply(payload);
    group.messageId = message.id;
  } else {
    const response = await interaction.reply({ ...payload, withResponse: true });
    group.messageId = response.resource?.message?.id ?? null;
  }
  data.groups[group.id] = group;
  await save(guildId);
}

async function handleMabarButton(interaction) {
  const [, action, id] = interaction.customId.split(':');
  const { guildId } = interaction;
  const group = store.get(guildId).groups[id];
  if (!group || !isOpen(group)) {
    await interaction.reply({ content: 'Ajakan mabar ini sudah ditutup.', flags: MessageFlags.Ephemeral });
    return;
  }
  const userId = interaction.user.id;

  if (action === 'join') {
    if (group.members.includes(userId)) {
      await interaction.reply({ content: 'Kamu sudah ikut 👍', flags: MessageFlags.Ephemeral });
      return;
    }
    if (group.members.length >= group.slots) {
      await interaction.reply({ content: 'Yah, slotnya sudah penuh.', flags: MessageFlags.Ephemeral });
      return;
    }
    group.members.push(userId);
    if (group.members.length >= group.slots) group.status = 'full';
  } else if (action === 'leave') {
    if (userId === group.hostId) {
      await interaction.reply({ content: 'Kamu pembuat ajakan ini. Pakai tombol **Tutup** kalau batal.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (!group.members.includes(userId)) {
      await interaction.reply({ content: 'Kamu belum ikut.', flags: MessageFlags.Ephemeral });
      return;
    }
    group.members = group.members.filter((m) => m !== userId);
    if (group.status === 'full') group.status = 'open';
  } else if (action === 'close') {
    const canClose = userId === group.hostId || interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages);
    if (!canClose) {
      await interaction.reply({ content: 'Cuma pembuat ajakan (atau mod) yang bisa menutup.', flags: MessageFlags.Ephemeral });
      return;
    }
    group.status = 'closed';
  } else {
    return;
  }

  await save(guildId);
  await interaction.update({ embeds: [buildEmbed(group)], components: buildButtons(group) });

  if (action === 'join' && group.status === 'full') {
    const when = group.startAt && group.startAt > Date.now() ? ` Mulai ${discordTime(group.startAt, 'R')}.` : ' Gas sekarang!';
    await interaction.followUp({
      content: `✅ Tim **${group.game}** lengkap! ${group.members.map((m) => `<@${m}>`).join(' ')}${when}`,
      allowedMentions: { users: group.members },
    }).catch(() => {});
  } else if (action === 'join') {
    const name = getDisplayName(interaction.member, interaction.user);
    console.log(`🎮 ${name} joined mabar #${group.id}`);
  }
}

// Start-time pings and expiry, per server
async function tick(client) {
  for (const guildId of allGuildIds(client)) await tickGuild(client, guildId);
}

async function tickGuild(client, guildId) {
  const data = store.get(guildId);
  const now = Date.now();
  let changed = false;
  for (const group of Object.values(data.groups)) {
    if (isOpen(group) && group.startAt && !group.startPinged && now >= group.startAt) {
      group.startPinged = true;
      changed = true;
      if (group.members.length > 1) {
        const channel = await client.channels.fetch(group.channelId).catch(() => null);
        await channel?.send({
          content: `### ⏰ Waktunya mabar ${group.game}!\n${group.members.map((m) => `<@${m}>`).join(' ')}`,
          allowedMentions: { users: group.members },
        }).catch(() => {});
      }
    }

    const expiresAt = (group.startAt ?? group.createdAt) + EXPIRE_AFTER_MS;
    if (isOpen(group) && now >= expiresAt) {
      group.status = 'expired';
      changed = true;
      await updateMessage(client, group);
    }
    // Forget finished groups after a day
    if (!isOpen(group) && now - expiresAt > DAY_MS) {
      delete data.groups[group.id];
      changed = true;
    }
  }
  if (changed) await save(guildId);
}

function startMabar(client) {
  setInterval(() => tick(client).catch(console.error), TICK_MS);
}

module.exports = { handleMabar, handleMabarButton, startMabar, buildEmbed };
