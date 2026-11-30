// /event: admins schedule community events. The bot announces it, adds it to Discord's
// Events tab, and pings the "Events" role 1 hour and 10 minutes before it starts.
// Saved to data/events.json so reminders survive a restart.
const {
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
} = require('discord.js');
const { loadJson, saveJson } = require('../storage');
const { getSetting } = require('../guildSettings');
const { takeId, releaseId } = require('../guildIds');
const { getDisplayName } = require('../utils');
const {
  MINUTE_MS,
  HOUR_MS,
  DAY_MS,
  getWibParts,
  wibToTimestamp,
  isValidDate,
  discordTime,
} = require('../time');

const DATA_FILE = 'events.json';
const TICK_MS = 30 * 1000;
const DEFAULT_DURATION_MS = 2 * HOUR_MS; // Discord's Events tab needs an end time


const data = loadJson(DATA_FILE, { nextId: 1, items: [] });

function save() {
  return saveJson(DATA_FILE, data).catch((error) => {
    console.error('Error saving events:', error.message);
  });
}

// tanggal "05/12" or "05/12/2026", jam "20:00" (WIB) -> timestamp (or null)
function parseEventTime(dateText, timeText, now = Date.now()) {
  const date = dateText.trim().match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/);
  const time = timeText.trim().match(/^(\d{1,2})[:.](\d{2})$/);
  if (!date || !time) return null;

  const day = Number(date[1]);
  const month = Number(date[2]);
  const hour = Number(time[1]);
  const minute = Number(time[2]);
  if (hour > 23 || minute > 59) return null;

  let year = date[3] ? Number(date[3]) : getWibParts(now).year;
  if (year < 100) year += 2000;
  if (!isValidDate(year, month, day)) return null;

  let at = wibToTimestamp(year, month, day, hour, minute);
  // No year given and the date already passed -> next year
  if (!date[3] && at < now && isValidDate(year + 1, month, day)) {
    at = wibToTimestamp(year + 1, month, day, hour, minute);
  }
  return at;
}

// The server's events role (set in /pengaturan), or null
const eventsRole = (guildId) => getSetting(guildId, 'eventsRoleId');

function rolePing(event) {
  const roleId = eventsRole(event.guildId);
  return roleId ? `<@&${roleId}> ` : '';
}

// Replies ephemerally, whether or not the reply was deferred
function answer(interaction, content) {
  return interaction.deferred
    ? interaction.editReply({ content })
    : interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

async function handleCreate(interaction) {
  const title = interaction.options.getString('judul').trim();
  const dateText = interaction.options.getString('tanggal');
  const timeText = interaction.options.getString('jam');
  let startAt = parseEventTime(dateText, timeText);
  // Everyday language ("sabtu", "besok", "jam 8 malam") is read by the AI
  if (!startAt) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    startAt = await require('../timeParse').parseWhenSmart(`${dateText} ${timeText}`);
  }
  const description = interaction.options.getString('deskripsi')?.trim() || null;
  const location = interaction.options.getString('lokasi')?.trim() || `Discord ${interaction.guild.name}`;
  const channel = interaction.options.getChannel('channel') ?? interaction.channel;

  // The bot posts with its own permissions, so the host must be allowed to post in that channel too
  if (!channel.permissionsFor(interaction.member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
    await answer(interaction, `Kamu sendiri tidak bisa mengirim pesan di ${channel}, jadi acara tidak bisa diumumkan di sana.`);
    return;
  }
  if (!startAt) {
    await answer(interaction, 'Tanggal/jamnya belum aku pahami. Contoh: tanggal `05/12` atau `sabtu depan`, jam `20:00` atau `jam 8 malam` (WIB).');
    return;
  }
  if (startAt < Date.now() + 5 * MINUTE_MS || startAt > Date.now() + 365 * DAY_MS) {
    await answer(interaction, `Waktu acara harus minimal 5 menit dari sekarang dan maksimal 1 tahun ke depan (aku baca: ${discordTime(startAt, 'F')}).`);
    return;
  }

  if (!interaction.deferred) await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  // Also add it to the server's Events tab, so members can click "Interested"
  let scheduledEventId = null;
  try {
    const scheduledEvent = await interaction.guild.scheduledEvents.create({
      name: title,
      description: description ?? undefined,
      scheduledStartTime: new Date(startAt),
      scheduledEndTime: new Date(startAt + DEFAULT_DURATION_MS),
      privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
      entityType: GuildScheduledEventEntityType.External,
      entityMetadata: { location },
    });
    scheduledEventId = scheduledEvent.id;
  } catch (error) {
    console.error('Could not add event to the Events tab:', error.message);
  }

  const event = {
    id: takeId(data, interaction.guildId),
    guildId: interaction.guildId,
    channelId: channel.id,
    title,
    description,
    location,
    startAt,
    scheduledEventId,
    createdBy: interaction.user.id,
    reminded1h: false,
    reminded10m: false,
  };

  const embed = new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle(`📅 ${title}`)
    .setDescription(description)
    .addFields(
      { name: '🕒 Waktu', value: `${discordTime(startAt, 'F')}\n${discordTime(startAt, 'R')}` },
      { name: '📍 Lokasi', value: location },
    )
    .setFooter({
      text: `Dibuat oleh ${getDisplayName(interaction.member, interaction.user)} • Acara #${event.id}`,
    });

  try {
    await channel.send({
      content: `## 📅 Acara Baru\n${rolePing(event) ? `${rolePing(event)}akan diingatkan` : 'Pengingat dikirim'} 1 jam dan 10 menit sebelum mulai.`,
      embeds: [embed],
      allowedMentions: { parse: [] }, // no ping now, only in the reminders
    });
  } catch (error) {
    console.error('Error announcing event:', error.message);
    await interaction.editReply(`Aku tidak bisa mengirim pesan ke ${channel}. Cek izin bot di channel itu ya.`);
    releaseId(data, interaction.guildId);
    if (scheduledEventId) await interaction.guild.scheduledEvents.delete(scheduledEventId).catch(() => {});
    return;
  }

  data.items.push(event);
  await save();
  await interaction.editReply(
    `✅ Acara **#${event.id} ${title}** dijadwalkan ${discordTime(startAt, 'F')}`
    + `${scheduledEventId ? ' dan masuk ke tab Events' : ''}.`,
  );
}

async function handleList(interaction) {
  const upcoming = data.items
    .filter((e) => e.guildId === interaction.guildId)
    .sort((a, b) => a.startAt - b.startAt);

  const content = upcoming.length
    ? `**Acara mendatang:**\n${upcoming.map((e) => `\`#${e.id}\` **${e.title}** — ${discordTime(e.startAt, 'F')} (${discordTime(e.startAt, 'R')})`).join('\n')}`
    : 'Belum ada acara terjadwal. Buat pakai `/event buat`.';

  await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

async function handleCancel(interaction) {
  const id = interaction.options.getInteger('nomor');
  const index = data.items.findIndex((e) => e.id === id && e.guildId === interaction.guildId);

  if (index === -1) {
    await interaction.reply({
      content: `Acara \`#${id}\` tidak ditemukan. Cek nomornya di \`/event daftar\`.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const [event] = data.items.splice(index, 1);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral }); // the cleanup below can be slow
  await save();

  if (event.scheduledEventId) {
    await interaction.guild.scheduledEvents.delete(event.scheduledEventId).catch(() => {});
  }
  const channel = await interaction.client.channels.fetch(event.channelId).catch(() => null);
  await channel?.send({ content: `❌ Acara **${event.title}** dibatalkan.`, allowedMentions: { parse: [] } }).catch(() => {});

  await interaction.editReply(`🗑️ Acara \`#${event.id}\` **${event.title}** dibatalkan.`);
}

async function handleEvent(interaction) {
  const subcommand = interaction.options.getSubcommand();
  // Checked here too, not only through Discord's command permissions (an admin could widen those)
  if (subcommand !== 'daftar' && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageEvents)) {
    await interaction.reply({ content: 'Cuma admin (izin Manage Events) yang bisa mengatur acara.', flags: MessageFlags.Ephemeral });
    return undefined;
  }
  if (subcommand === 'buat') return handleCreate(interaction);
  if (subcommand === 'daftar') return handleList(interaction);
  if (subcommand === 'batal') return handleCancel(interaction);
  return undefined;
}

async function sendReminder(client, event, text) {
  try {
    const channel = await client.channels.fetch(event.channelId);
    await channel.send({
      content: `${rolePing(event)}${text}`,
      allowedMentions: { roles: eventsRole(event.guildId) ? [eventsRole(event.guildId)] : [] },
    });
  } catch (error) {
    console.error(`Error sending reminder for event #${event.id}:`, error.message);
  }
}

async function checkEventReminders(client) {
  const now = Date.now();
  let changed = false;

  for (const event of data.items) {
    const untilStart = event.startAt - now;

    if (!event.reminded10m && untilStart <= 10 * MINUTE_MS && untilStart > -5 * MINUTE_MS) {
      event.reminded10m = true;
      event.reminded1h = true;
      changed = true;
      await sendReminder(client, event,
        `🔔 **${event.title}** dimulai ${discordTime(event.startAt, 'R')}! Siap-siap ya.\n📍 ${event.location}`);
    } else if (!event.reminded1h && untilStart <= HOUR_MS && untilStart > 10 * MINUTE_MS) {
      event.reminded1h = true;
      changed = true;
      await sendReminder(client, event,
        `⏰ **${event.title}** dimulai ${discordTime(event.startAt, 'R')} (${discordTime(event.startAt, 't')}).\n📍 ${event.location}`);
    }
  }

  // Forget events that started more than an hour ago
  const before = data.items.length;
  data.items = data.items.filter((e) => e.startAt > now - HOUR_MS);
  if (changed || data.items.length !== before) await save();
}

function startEvents(client) {
  setInterval(() => checkEventReminders(client).catch(console.error), TICK_MS);
  checkEventReminders(client).catch(console.error);
}

module.exports = { handleEvent, startEvents, parseEventTime };
