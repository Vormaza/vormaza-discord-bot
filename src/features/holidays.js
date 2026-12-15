// Indonesian holidays: a greeting in each server's general channel at 07:00 WIB on the day, a countdown a few days
// before the big ones, and /harilibur for upcoming holidays.
// Dates come from Google's public Indonesian holiday calendar (moving dates like Lebaran included).
const { EmbedBuilder } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getGuildChannel, allGuildIds } = require('../guildSettings');
const { generateText, logApiError } = require('../ai');
const {
  HOLIDAY_CALENDAR_URL,
  HOLIDAY_GREETING_HOUR_WIB,
  HOLIDAY_COUNTDOWN_DAYS,
} = require('../config');
const { getWibParts, getWibDateKey, discordTime, DAY_MS } = require('../time');

const DATA_FILE = 'holidays.json';
const TICK_MS = 60 * 1000;
const CALENDAR_CACHE_MS = 12 * 60 * 60 * 1000;

// Observances (not days off) that are still worth a greeting
const EXTRA_OBSERVANCES = /ramadan|paskah/i;
// Big holidays that also get a countdown
const MAJOR_HOLIDAYS = /idul fitri|hari raya natal|hari tahun baru|kemerdekaan|imlek/i;

const greetingPrompt = (serverName) => `Kamu menulis ucapan hari besar untuk server Discord Indonesia "${serverName}".
- Tulis 1-2 kalimat hangat dan santai dalam Bahasa Indonesia, boleh 1-2 emoji yang pas.
- Untuk hari raya keagamaan, tetap hormat dan inklusif (ucapkan untuk yang merayakan).
- Jangan berlebihan, jangan pakai mention, jangan pakai tanda kutip.`;

const store = createGuildStore(DATA_FILE, () => ({ lastRunDate: null, greeted: [] }));
let calendar = { events: [], loadedAt: 0 };
const running = new Set(); // guildIds
const retryAt = new Map(); // guildId -> timestamp of the next try after a failure
const failures = new Map(); // `${guildId}:${date}` -> failed tries today
const MAX_TRIES = 6; // ~1.5 hours of retries, then give up for the day and tell the owner

function save(guildId) {
  return store.save(guildId).catch((error) => console.error('Error saving holidays:', error.message));
}

// "Hari Idul Fitri (belum pasti)" -> "Hari Idul Fitri"
function cleanName(name) {
  return name.replace(/\s*\(belum pasti\)/i, '').replace(/\\,/g, ',').trim();
}

function parseIcs(text) {
  const events = [];
  for (const block of text.replace(/\r\n[ \t]/g, '').split('BEGIN:VEVENT').slice(1)) {
    const date = block.match(/DTSTART;VALUE=DATE:(\d{8})/)?.[1];
    const summary = block.match(/\nSUMMARY:(.*)/)?.[1]?.trim();
    const description = block.match(/\nDESCRIPTION:(.*)/)?.[1] ?? '';
    if (!date || !summary) continue;

    const isPublicHoliday = /hari libur nasional/i.test(description);
    const isJointLeave = /cuti bersama|joint holiday/i.test(summary);
    if (isJointLeave || !(isPublicHoliday || EXTRA_OBSERVANCES.test(summary))) continue;

    events.push({
      dateKey: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`,
      name: cleanName(summary),
      tentative: /belum pasti/i.test(summary),
    });
  }
  return events.sort((a, b) => a.dateKey.localeCompare(b.dateKey));
}

async function getHolidays() {
  if (Date.now() - calendar.loadedAt < CALENDAR_CACHE_MS && calendar.events.length) return calendar.events;
  const response = await fetch(HOLIDAY_CALENDAR_URL, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Holiday calendar HTTP ${response.status}`);
  calendar = { events: parseIcs(await response.text()), loadedAt: Date.now() };
  return calendar.events;
}

function daysUntil(dateKey) {
  const today = Date.parse(`${getWibDateKey()}T00:00:00+07:00`);
  return Math.round((Date.parse(`${dateKey}T00:00:00+07:00`) - today) / DAY_MS);
}

async function writeGreeting(name, serverName) {
  try {
    return await generateText({
      system: greetingPrompt(serverName),
      content: `Tulis ucapan untuk: ${name}`,
      maxTokens: 2048,
    });
  } catch (error) {
    logApiError('holiday greeting', error);
    return `Selamat ${name}! 🎉`;
  }
}

async function announceToday(client, guildId) {
  const channel = getGuildChannel(client, guildId, 'generalChannelId');
  if (!channel) return;
  const data = store.get(guildId);

  const holidays = await getHolidays();
  const todayKey = getWibDateKey();

  // Greeting on the day (multi-day holidays like Idul Fitri are greeted once)
  for (const holiday of holidays.filter((h) => h.dateKey === todayKey)) {
    if (data.greeted.includes(holiday.name.toLowerCase())) continue;
    const greeting = await writeGreeting(holiday.name, channel.guild.name);
    const embed = new EmbedBuilder()
      .setColor(0xe74c3c)
      .setTitle(`🎉 ${holiday.name}`)
      .setDescription(greeting)
      .setFooter({ text: channel.guild.name });
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    data.greeted.push(holiday.name.toLowerCase());
    console.log(`🎉 Holiday greeting (${guildId}): ${holiday.name}`);
  }

  // Countdown for the big ones
  for (const holiday of holidays.filter((h) => daysUntil(h.dateKey) === HOLIDAY_COUNTDOWN_DAYS)) {
    if (!MAJOR_HOLIDAYS.test(holiday.name)) continue;
    const at = Date.parse(`${holiday.dateKey}T00:00:00+07:00`);
    await channel.send({
      content: `### ⏳ ${HOLIDAY_COUNTDOWN_DAYS} hari lagi menuju ${holiday.name}\n${discordTime(at, 'D')}. Ada rencana apa nih? 🎉`,
      allowedMentions: { parse: [] },
    });
  }

  // Forget greeted names after a few days so next year's greeting still happens
  const recentNames = new Set(holidays
    .filter((h) => daysUntil(h.dateKey) <= 0 && daysUntil(h.dateKey) > -5)
    .map((h) => h.name.toLowerCase()));
  data.greeted = data.greeted.filter((name) => recentNames.has(name));
}

async function checkDaily(client) {
  const todayKey = getWibDateKey();
  if (getWibParts().hour < HOLIDAY_GREETING_HOUR_WIB) return;
  for (const guildId of allGuildIds(client)) {
    const data = store.get(guildId);
    if (running.has(guildId) || data.lastRunDate === todayKey) continue;
    if (Date.now() < (retryAt.get(guildId) ?? 0)) continue;
    if (!getGuildChannel(client, guildId, 'generalChannelId')) continue;

    running.add(guildId);
    try {
      await announceToday(client, guildId);
      data.lastRunDate = todayKey; // only after it worked, so a failed calendar fetch is retried
    } catch (error) {
      const key = `${guildId}:${todayKey}`;
      const tries = (failures.get(key) ?? 0) + 1;
      failures.set(key, tries);
      if (tries >= MAX_TRIES) {
        data.lastRunDate = todayKey; // stop for today
        require('./maintenance').reportProblem(`holiday-${guildId}`, `Ucapan hari libur gagal terkirim ${tries}x hari ini: \`${error.message}\``);
      } else {
        console.error(`Error with holiday greetings (try ${tries}, retrying in 15 min):`, error.message);
        retryAt.set(guildId, Date.now() + 15 * 60 * 1000);
      }
    } finally {
      await save(guildId);
      running.delete(guildId);
    }
  }
}

// /harilibur: the next holidays
async function handleHariLibur(interaction) {
  await interaction.deferReply();
  let holidays;
  try {
    holidays = await getHolidays();
  } catch (error) {
    console.error('Holiday calendar failed:', error.message);
    await interaction.editReply('Gagal mengambil kalender hari libur, coba lagi nanti ya 🙏');
    return;
  }

  const upcoming = holidays.filter((h) => daysUntil(h.dateKey) >= 0).slice(0, 8);
  const lines = upcoming.map((h) => {
    const at = Date.parse(`${h.dateKey}T00:00:00+07:00`);
    const days = daysUntil(h.dateKey);
    const when = days === 0 ? '**hari ini!**' : `${days} hari lagi`;
    return `${discordTime(at, 'D')} — **${h.name}**${h.tentative ? ' *(tanggal bisa berubah)*' : ''} · ${when}`;
  });

  const embed = new EmbedBuilder()
    .setColor(0xe74c3c)
    .setTitle('📅 Hari libur & hari besar terdekat')
    .setDescription(lines.join('\n') || 'Belum ada data.')
    .setFooter({ text: 'Sumber: kalender hari libur Indonesia Google' });
  await interaction.editReply({ embeds: [embed] });
}

// Next holiday, for the bot's rotating status
// The calendar as last loaded (empty until the first load)
function cachedHolidays() {
  return calendar.events;
}

function getNextHoliday() {
  const next = calendar.events.find((h) => daysUntil(h.dateKey) >= 0);
  return next ? { ...next, days: daysUntil(next.dateKey) } : null;
}

function startHolidays(client) {
  // First start after today's greeting hour: begin tomorrow instead of posting right away
  if (getWibParts().hour >= HOLIDAY_GREETING_HOUR_WIB) {
    for (const guildId of allGuildIds(client)) {
      const data = store.get(guildId);
      if (data.lastRunDate) continue;
      data.lastRunDate = getWibDateKey();
      save(guildId);
    }
  }
  getHolidays().catch((error) => console.error('Holiday calendar failed:', error.message));
  setInterval(() => checkDaily(client).catch(console.error), TICK_MS);
  checkDaily(client).catch(console.error);
}

module.exports = {
  startHolidays,
  handleHariLibur,
  getNextHoliday,
  cachedHolidays,
  // exported for testing
  parseIcs,
  getHolidays,
  daysUntil,
  announceToday,
};
