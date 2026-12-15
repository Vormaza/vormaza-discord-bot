// Rotating bot status: shows the song playing in YoiGan (if any), otherwise cycles through
// member count, feature tips, and countdowns (next holiday, puasa, Lebaran).
// On a special day (holiday, national or international day) every other turn is the greeting,
// even while a song plays: "💐 Selamat Hari Ibu!", "👨 Happy Father's Day!".
// The status is visible in EVERY server the bot is in, so it only ever shows YoiGan's public info,
// never anything from another server (e.g. a song playing there).
const { ActivityType } = require('discord.js');
const { YOIGAN_GUILD_ID } = require('../config');
const { truncate } = require('../utils');
const { getNowPlaying } = require('./music');
const { getNextHoliday, cachedHolidays } = require('./holidays');
const { todaysGreetings } = require('./specialDays');
const ramadan = require('./ramadan');

const ROTATE_MS = 60 * 1000;
const STREAM_URL = 'https://www.twitch.tv/vormaza';

let index = 0;
let tickCount = 0;

const custom = (state) => ({ type: ActivityType.Custom, name: 'custom', state: truncate(state, 128) });

function buildStatuses(client) {
  const memberCount = client.guilds.cache.get(YOIGAN_GUILD_ID)?.memberCount;
  const holiday = getNextHoliday();
  const ramadanLines = ramadan.statusLines();
  // Lebaran already has its own countdown while Ramadan lines show
  const holidayCountdown = holiday && holiday.days > 0 && holiday.days <= 60
    && !(ramadanLines.length && /idul fitri/i.test(holiday.name));

  return [
    { type: ActivityType.Streaming, name: 'Mention me!', url: STREAM_URL },
    memberCount && { type: ActivityType.Custom, name: 'custom', state: `👥 ${memberCount.toLocaleString('id-ID')} member YoiGan!` },
    { type: ActivityType.Custom, name: 'custom', state: '🎵 /musik putar • dengerin bareng di voice' },
    { type: ActivityType.Custom, name: 'custom', state: '🎮 Main /tebakgame, /tebak, /trivia, atau /tebaklagu' },
    holidayCountdown && custom(holiday.days === 1 ? `🎉 Besok ${holiday.name}!` : `🎉 ${holiday.name} ${holiday.days} hari lagi`),
    ...ramadanLines.map(custom),
    { type: ActivityType.Custom, name: 'custom', state: '💡 Punya ide buat server? /saran kirim' },
  ].filter(Boolean);
}

function updateStatus(client) {
  tickCount += 1;
  const greetings = todaysGreetings(cachedHolidays());
  if (greetings.length && tickCount % 2 === 0) {
    client.user.setPresence({ activities: [custom(greetings[(tickCount / 2) % greetings.length])] });
    return;
  }

  const song = getNowPlaying(YOIGAN_GUILD_ID);
  if (song) {
    client.user.setPresence({ activities: [{ type: ActivityType.Listening, name: truncate(song, 120) }] });
    return;
  }

  const statuses = buildStatuses(client);
  const status = statuses[index % statuses.length];
  index += 1;
  client.user.setPresence({ activities: [status] });
}

function startStatusRotation(client) {
  updateStatus(client);
  setInterval(() => updateStatus(client), ROTATE_MS);
}

module.exports = { startStatusRotation, buildStatuses };
