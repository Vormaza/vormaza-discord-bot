// Ramadan: reminders for sahur, imsak, and buka puasa in each server that has them on (YoiGan by default),
// with Jakarta's schedule for Jabodetabek. They are plain messages, so members can reply to one and ask
// ChatVM about another city ("kalau Surabaya kapan?"); the chat answers with the prayer_times tool.
// The dates of Ramadan and Lebaran come from the same holiday calendar as /harilibur.
const { EmbedBuilder } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getSetting, setSetting, getGuildChannel, allGuildIds } = require('../guildSettings');
const { getWibDateKey, wibToTimestamp, DAY_MS, MINUTE_MS } = require('../time');
const prayerTimes = require('./prayerTimes');

const TICK_MS = 20 * 1000;
const SEND_WINDOW_MS = 15 * MINUTE_MS; // a reminder missed by more than this (bot was down) is skipped
const SAHUR_BEFORE_IMSAK_MIN = 60;
const EVE_HOUR = 20; // the evening before the first day
const COUNTDOWN_DAYS = 60;

const store = createGuildStore('ramadan.json', () => ({ sent: {} }));
const sending = new Set();
let today = { dateKey: null, times: null }; // Jakarta's times for today (status line)

function isEnabled(guildId) {
  return getSetting(guildId, 'ramadan') === true;
}

async function setEnabled(guildId, enabled) {
  await setSetting(guildId, 'ramadan', enabled ? true : false);
}

const dayDiff = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const addDays = (dateKey, days) => new Date(Date.parse(`${dateKey}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

// The current or next Ramadan: { start, lebaran, tentative } from the holiday calendar
function ramadanPeriod(events, todayKey = getWibDateKey()) {
  const starts = events.filter((e) => /^1 ramadan/i.test(e.name));
  for (const start of starts) {
    const lebaran = events.find((e) => /idul fitri/i.test(e.name) && e.dateKey > start.dateKey);
    if (!lebaran || lebaran.dateKey < todayKey) continue;
    return { start: start.dateKey, lebaran: lebaran.dateKey, tentative: start.tentative || lebaran.tentative };
  }
  return null;
}

function currentPeriod() {
  return ramadanPeriod(require('./holidays').cachedHolidays());
}

// Is today (WIB) a day of Ramadan? (the chat starter only talks about puasa then)
function isRamadanToday() {
  return ramadanDay(currentPeriod(), getWibDateKey()) !== null;
}

// Day of Ramadan for a date (1-based), or null outside Ramadan
function ramadanDay(period, dateKey) {
  if (!period || dateKey < period.start || dateKey >= period.lebaran) return null;
  return dayDiff(period.start, dateKey) + 1;
}

const at = (dateKey, hhmm) => {
  const [y, m, d] = dateKey.split('-').map(Number);
  const [h, min] = hhmm.split(':').map(Number);
  return wibToTimestamp(y, m, d, h, min);
};

const footer = '-# Jadwal Jakarta & sekitarnya (Jabodetabek). Kota lain? Reply pesan ini, misal "kalau Surabaya kapan?"';

// Reminders due on this date: [{ key, at, text }]
function remindersFor(period, dateKey, times, tomorrowTimes) {
  const list = [];
  const day = ramadanDay(period, dateKey);
  if (day && times) {
    const last = addDays(dateKey, 1) === period.lebaran;
    list.push({
      key: 'sahur',
      at: at(dateKey, times.imsak) - SAHUR_BEFORE_IMSAK_MIN * MINUTE_MS,
      text: `🌙 **Sahur, sahur!** Imsak pukul **${times.imsak}**, Subuh ${times.subuh}. Jangan lupa minum air putih yang cukup 💧\n${footer}`,
    });
    list.push({
      key: 'imsak',
      at: at(dateKey, times.imsak),
      text: `⏰ **Imsak!** Waktunya berhenti makan dan minum, Subuh pukul ${times.subuh}. Selamat menjalankan puasa hari ke-${day} 🙏\n${footer}`,
    });
    list.push({
      key: 'buka',
      at: at(dateKey, times.maghrib),
      text: [
        `🍽️ **Waktunya berbuka puasa!** Maghrib pukul **${times.maghrib}**. ${last ? 'Puasa terakhir selesai, besok Lebaran! 🎉' : `Alhamdulillah, puasa hari ke-${day} selesai.`}`,
        "🤲 *Allahumma laka shumtu wa bika aamantu wa 'ala rizqika afthartu.*",
        footer,
      ].join('\n'),
    });
  }
  // The evening before the first day: the first sahur is tonight
  if (period && addDays(dateKey, 1) === period.start && tomorrowTimes) {
    list.push({
      key: 'eve',
      at: at(dateKey, `${EVE_HOUR}:00`),
      text: [
        `🌙 **Marhaban ya Ramadan!** Besok hari pertama puasa${period.tentative ? ' (tanggalnya masih menunggu sidang isbat)' : ''}.`,
        `Sahur pertama nanti dini hari, imsak pukul **${tomorrowTimes.imsak}** dan buka puasa pukul **${tomorrowTimes.maghrib}**. Selamat menunaikan ibadah puasa bagi yang menjalankan 🙏`,
        footer,
      ].join('\n'),
    });
  }
  return list;
}

function reminderChannel(client, guildId) {
  return getGuildChannel(client, guildId, 'ramadanChannelId') ?? getGuildChannel(client, guildId, 'generalChannelId');
}

async function tick(client) {
  await require('./holidays').getHolidays().catch(() => {}); // refreshes the calendar every 12 hours
  const guildIds = allGuildIds(client).filter((id) => isEnabled(id) && reminderChannel(client, id));
  const period = currentPeriod();
  const dateKey = getWibDateKey();
  const tomorrow = addDays(dateKey, 1);
  const relevant = period && (ramadanDay(period, dateKey) || tomorrow === period.start);
  if (!relevant) return;

  const times = ramadanDay(period, dateKey) ? await prayerTimes.getJakartaDay(dateKey) : null;
  if (times) today = { dateKey, times };
  const tomorrowTimes = tomorrow === period.start ? await prayerTimes.getJakartaDay(tomorrow) : null;
  const now = Date.now();
  const due = remindersFor(period, dateKey, times, tomorrowTimes).filter((r) => now >= r.at && now - r.at < SEND_WINDOW_MS);

  for (const guildId of guildIds) {
    if (sending.has(guildId)) continue;
    const data = store.get(guildId);
    const sent = data.sent[dateKey] ?? [];
    const todo = due.filter((r) => !sent.includes(r.key));
    if (!todo.length) continue;
    sending.add(guildId);
    try {
      const channel = reminderChannel(client, guildId);
      for (const reminder of todo) {
        await channel.send({ content: reminder.text, allowedMentions: { parse: [] } });
        sent.push(reminder.key);
        data.sent = { [dateKey]: sent }; // only today's list is kept
        await store.save(guildId);
      }
    } catch (error) {
      console.error('Ramadan reminder failed:', error.message);
    } finally {
      sending.delete(guildId);
    }
  }
}

// Lines for the bot's status (shown in every server): Ramadan/Lebaran countdowns and today's buka time
function statusLines(now = Date.now()) {
  const period = currentPeriod();
  if (!period) return [];
  const dateKey = getWibDateKey(now);
  const day = ramadanDay(period, dateKey);
  const toLebaran = dayDiff(dateKey, period.lebaran);
  if (day) {
    const lines = [`🌙 Ramadan hari ke-${day} · Lebaran ${toLebaran} hari lagi`];
    if (today.dateKey === dateKey && today.times && now < at(dateKey, today.times.maghrib)) {
      lines.push(`🍽️ Buka puasa hari ini ${today.times.maghrib} WIB (Jabodetabek)`);
    }
    return lines;
  }
  const toStart = dayDiff(dateKey, period.start);
  if (toStart < 0 || toStart > COUNTDOWN_DAYS) return [];
  return [
    toStart === 1 ? '🌙 Besok mulai puasa! Marhaban ya Ramadan' : `🌙 Puasa ${toStart} hari lagi`,
    `🕌 Lebaran ${toLebaran} hari lagi`,
  ];
}

const formatDate = (dateKey) => new Date(`${dateKey}T00:00:00+07:00`).toLocaleDateString('id-ID', {
  timeZone: 'Asia/Jakarta', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
});

// /jadwalsholat [kota]
async function handleJadwalSholat(interaction) {
  const place = interaction.options.getString('kota');
  await interaction.deferReply();
  const dateKey = getWibDateKey();
  let result = null;
  try {
    result = await prayerTimes.getPrayerTimes(place, dateKey);
  } catch (error) {
    console.error('Prayer times failed:', error.message);
    await interaction.editReply('Jadwalnya lagi tidak bisa diambil 😕 Coba lagi sebentar lagi ya.');
    return;
  }
  if (!result) {
    await interaction.editReply(`Kota **${place}** tidak ketemu 😕 Coba tulis nama kota/kabupaten lain, contoh: Surabaya, Kab. Bogor, Tokyo.`);
    return;
  }

  const t = result.times;
  const day = ramadanDay(currentPeriod(), dateKey);
  const zone = result.timezone ? `waktu setempat (${result.timezone})` : 'waktu setempat';
  const embed = new EmbedBuilder()
    .setColor(0x2ecc71)
    .setTitle(`🕌 Jadwal sholat ${result.location}`)
    .setDescription([
      formatDate(dateKey),
      day && `🌙 **Ramadan hari ke-${day}** · Imsak **${t.imsak}** · Buka puasa **${t.maghrib}**`,
    ].filter(Boolean).join('\n'))
    .addFields(
      { name: 'Imsak', value: t.imsak ?? '—', inline: true },
      { name: 'Subuh', value: t.subuh ?? '—', inline: true },
      { name: 'Terbit', value: t.terbit ?? '—', inline: true },
      { name: 'Dzuhur', value: t.dzuhur ?? '—', inline: true },
      { name: 'Ashar', value: t.ashar ?? '—', inline: true },
      { name: 'Maghrib', value: t.maghrib ?? '—', inline: true },
      { name: 'Isya', value: t.isya ?? '—', inline: true },
    )
    .setFooter({ text: `Jam ${zone} · Sumber: ${result.source}` });
  await interaction.editReply({ embeds: [embed] });
}

function startRamadan(client) {
  setInterval(() => tick(client).catch((error) => console.error('Ramadan tick failed:', error.message)), TICK_MS);
  tick(client).catch((error) => console.error('Ramadan tick failed:', error.message));
}

module.exports = {
  isEnabled,
  setEnabled,
  startRamadan,
  statusLines,
  isRamadanToday,
  handleJadwalSholat,
  // exported for testing
  ramadanPeriod,
  ramadanDay,
  remindersFor,
  tick,
};
