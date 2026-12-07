// Rotating bot status: shows the song playing in YoiGan (if any), otherwise cycles through
// member count, feature tips, and the next holiday countdown.
// The status is visible in EVERY server the bot is in, so it only ever shows YoiGan's public info,
// never anything from another server (e.g. a song playing there).
const { ActivityType } = require('discord.js');
const { YOIGAN_GUILD_ID } = require('../config');
const { truncate } = require('../utils');
const { getNowPlaying } = require('./music');
const { getNextHoliday } = require('./holidays');

const ROTATE_MS = 60 * 1000;
const STREAM_URL = 'https://www.twitch.tv/vormaza';

let index = 0;

function buildStatuses(client) {
  const memberCount = client.guilds.cache.get(YOIGAN_GUILD_ID)?.memberCount;
  const holiday = getNextHoliday();

  return [
    { type: ActivityType.Streaming, name: 'Mention me!', url: STREAM_URL },
    memberCount && { type: ActivityType.Custom, name: 'custom', state: `👥 ${memberCount.toLocaleString('id-ID')} member YoiGan!` },
    { type: ActivityType.Custom, name: 'custom', state: '🎵 /musik putar • dengerin bareng di voice' },
    { type: ActivityType.Custom, name: 'custom', state: '🎮 Main /tebakgame, /tebak, /trivia, atau /tebaklagu' },
    holiday && holiday.days <= 60 && {
      type: ActivityType.Custom,
      name: 'custom',
      state: holiday.days === 0 ? `🎉 Hari ini ${holiday.name}!` : `🎉 ${holiday.name} ${holiday.days} hari lagi`,
    },
    { type: ActivityType.Custom, name: 'custom', state: '💡 Punya ide buat server? /saran kirim' },
  ].filter(Boolean);
}

function updateStatus(client) {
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
