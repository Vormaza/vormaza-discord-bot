// /ingatkan: personal reminders ("30m main ranked"). Saved to data/reminders.json.
const { MessageFlags } = require('discord.js');
const { loadJson, saveJson } = require('../storage');
const { MAX_REMINDERS_PER_USER, MAX_REMINDER_DAYS } = require('../config');
const { truncate } = require('../utils');
const {
  MINUTE_MS,
  DAY_MS,
  getWibParts,
  wibToTimestamp,
  parseDuration,
  discordTime,
} = require('../time');

const DATA_FILE = 'reminders.json';
const TICK_MS = 15 * 1000;
const MAX_TEXT_LENGTH = 200;

const data = loadJson(DATA_FILE, { nextId: 1, items: [] });

// Reminders made in this server (older ones without a server are only listed in YoiGan, where they were made)
const inThisServer = (r, interaction) => (r.guildId ?? require('../config').YOIGAN_GUILD_ID) === (interaction.guildId ?? null);

function save() {
  return saveJson(DATA_FILE, data).catch((error) => {
    console.error('Error saving reminders:', error.message);
  });
}

// "30m", "2j", "1j30m", "1 hari", "20:00", "jam 20.00" -> timestamp (or null)
function parseWhen(input, now = Date.now()) {
  const text = input.trim().toLowerCase();

  const clock = text.match(/^(?:jam\s*)?(\d{1,2})[:.](\d{2})$/);
  if (clock) {
    const hour = Number(clock[1]);
    const minute = Number(clock[2]);
    if (hour > 23 || minute > 59) return null;
    const today = getWibParts(now);
    let at = wibToTimestamp(today.year, today.month, today.day, hour, minute);
    if (at <= now) at += DAY_MS; // already passed today -> tomorrow
    return at;
  }

  const duration = parseDuration(text);
  return duration ? now + duration : null;
}

// Replies ephemerally, whether or not the reply was deferred
function answer(interaction, content) {
  return interaction.deferred
    ? interaction.editReply({ content })
    : interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

async function handleCreate(interaction) {
  const timeText = interaction.options.getString('waktu');
  const text = truncate(interaction.options.getString('pesan').trim(), MAX_TEXT_LENGTH);
  const linkProblem = require('./guard').repostLinkProblem(text);
  if (linkProblem) {
    await interaction.reply({ content: linkProblem, flags: MessageFlags.Ephemeral });
    return;
  }
  // Everyday language ("besok jam 7 malam") goes through the AI, which can take a second or two
  const { parseWhenSmart, needsAi } = require('../timeParse');
  if (needsAi(timeText)) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const when = await parseWhenSmart(timeText);
  const now = Date.now();

  if (!when) {
    await answer(interaction, 'Waktunya belum aku pahami. Contoh: `30m`, `2j`, `20:00`, `besok jam 7 malam`, `sabtu depan jam 8`.');
    return;
  }
  if (when - now < MINUTE_MS || when - now > MAX_REMINDER_DAYS * DAY_MS) {
    await answer(interaction, `Waktunya harus antara 1 menit sampai ${MAX_REMINDER_DAYS} hari dari sekarang (aku baca: ${discordTime(when, 'F')}).`);
    return;
  }

  const mine = data.items.filter((r) => r.userId === interaction.user.id && inThisServer(r, interaction));
  if (mine.length >= MAX_REMINDERS_PER_USER) {
    await answer(interaction, `Kamu sudah punya ${MAX_REMINDERS_PER_USER} pengingat aktif. Batalkan salah satu dulu pakai \`/ingatkan batal\`.`);
    return;
  }

  const reminder = {
    id: require('../guildIds').takeId(data, interaction.guildId),
    userId: interaction.user.id,
    guildId: interaction.guildId ?? null,
    channelId: interaction.channelId,
    text,
    dueAt: when,
    createdAt: now,
  };
  data.items.push(reminder);
  await save();

  await answer(interaction, `⏰ Oke! Aku ingatkan ${discordTime(when, 'F')} (${discordTime(when, 'R')}):\n> ${text}`);
}

async function handleList(interaction) {
  const mine = data.items
    .filter((r) => r.userId === interaction.user.id && inThisServer(r, interaction))
    .sort((a, b) => a.dueAt - b.dueAt);

  // Each line is shortened so the list always fits in one message
  const content = mine.length
    ? `**Pengingat kamu:**\n${mine.map((r) => `\`#${r.id}\` ${discordTime(r.dueAt, 'R')} — ${truncate(r.text, 100)}`).join('\n')}`
    : 'Kamu belum punya pengingat. Buat pakai `/ingatkan buat`.';

  await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

async function handleCancel(interaction) {
  const id = interaction.options.getInteger('nomor');
  const index = data.items.findIndex((r) => r.id === id && r.userId === interaction.user.id && inThisServer(r, interaction));

  if (index === -1) {
    await interaction.reply({
      content: `Pengingat \`#${id}\` tidak ditemukan. Cek nomornya di \`/ingatkan daftar\`.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const [removed] = data.items.splice(index, 1);
  await save();
  await interaction.reply({
    content: `🗑️ Pengingat \`#${removed.id}\` dibatalkan: ${removed.text}`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleIngatkan(interaction) {
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'buat') return handleCreate(interaction);
  if (subcommand === 'daftar') return handleList(interaction);
  if (subcommand === 'batal') return handleCancel(interaction);
  return undefined;
}

async function sendDueReminders(client) {
  const now = Date.now();
  const due = data.items.filter((r) => r.dueAt <= now);
  if (!due.length) return;

  data.items = data.items.filter((r) => r.dueAt > now);
  await save();

  for (const reminder of due) {
    const lateMinutes = Math.round((now - reminder.dueAt) / MINUTE_MS);
    const lateNote = lateMinutes >= 2 ? `\n-# Telat ${lateMinutes} menit karena bot sempat offline.` : '';
    try {
      const channel = await client.channels.fetch(reminder.channelId);
      await channel.send({
        content: `⏰ <@${reminder.userId}>, pengingat: **${reminder.text}**${lateNote}`,
        allowedMentions: { users: [reminder.userId] },
      });
    } catch (error) {
      console.error(`Error sending reminder #${reminder.id}:`, error.message);
    }
  }
}

function startReminders(client) {
  setInterval(() => sendDueReminders(client).catch(console.error), TICK_MS);
  sendDueReminders(client).catch(console.error); // anything that came due while offline
}

module.exports = { handleIngatkan, startReminders, parseWhen };
