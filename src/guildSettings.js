// Per-server settings: which channel gets announcements, reports, minigames, and so on.
// YoiGan's defaults come from config.js; other servers set theirs with /pengaturan.
// A feature that posts on its own (welcome, awards, free games, ...) only runs where its channel is set.
const { createGuildStore } = require('./storage');
const config = require('./config');

// key -> label shown in /pengaturan
const CHANNEL_SETTINGS = {
  generalChannelId: 'Channel umum (sambutan, pengumuman, penghargaan, ulang tahun, game gratis)',
  modChannelId: 'Channel mod (laporan, penjaga server)',
  minigamesChannelId: 'Channel minigame',
  feedbackChannelId: 'Channel saran (/saran)',
  rulesChannelId: 'Channel rules (dibaca AI)',
  confessionsChannelId: 'Channel confessions',
  bumpChannelId: 'Channel bump DISBOARD',
  forumChannelId: 'Forum tanya-jawab (post baru dijawab AI kalau belum ada yang jawab)',
  messageLogChannelId: 'Channel log pesan dihapus/diedit (kosong = channel mod)',
  ramadanChannelId: 'Channel pengingat sahur, imsak, dan buka (kosong = channel umum)',
};
const ROLE_SETTINGS = {
  motwRoleId: 'Role Member of the Week',
  eventsRoleId: 'Role yang diingatkan saat ada /event',
};

const YOIGAN_DEFAULTS = {
  generalChannelId: config.WELCOME_CHANNEL_ID,
  modChannelId: config.MOD_CHANNEL_ID,
  minigamesChannelId: config.MINIGAMES_CHANNEL_ID,
  feedbackChannelId: config.FEEDBACK_CHANNEL_ID,
  rulesChannelId: config.RULES_CHANNEL_ID,
  bumpChannelId: config.BUMP_CHANNEL_ID,
  motwRoleId: config.MOTW_ROLE_ID,
  eventsRoleId: config.EVENTS_ROLE_ID,
  activityExcludedChannelIds: config.ACTIVITY_EXCLUDED_CHANNEL_IDS,
  ramadan: true, // sahur/imsak/buka reminders; other servers switch them on in /pengaturan fitur
};

const store = createGuildStore('settings.json', () => ({}));

function getSettings(guildId) {
  if (!guildId) return {};
  const defaults = guildId === config.YOIGAN_GUILD_ID ? YOIGAN_DEFAULTS : {};
  return { ...defaults, ...store.get(guildId) };
}

// One setting, or null if this server hasn't set it
function getSetting(guildId, key) {
  return getSettings(guildId)[key] ?? null;
}

// True once an admin has set (or switched off) this setting in /pengaturan
function isSettingSet(guildId, key) {
  return Boolean(guildId) && Object.prototype.hasOwnProperty.call(store.get(guildId), key);
}

// null turns a feature off (it also overrides YoiGan's default, so admins can really switch it off)
async function setSetting(guildId, key, value) {
  store.get(guildId)[key] = value ?? null;
  await store.save(guildId);
}

// The configured channel as a channel object, only if it belongs to that server
function getGuildChannel(client, guildId, key) {
  const id = getSetting(guildId, key);
  const channel = id ? client.channels.cache.get(id) : null;
  return channel?.guildId === guildId ? channel : null;
}

// Servers the bot is in (schedulers loop over these)
function allGuildIds(client) {
  return [...client.guilds.cache.keys()];
}

module.exports = {
  getSettings, getSetting, isSettingSet, setSetting, getGuildChannel, allGuildIds, CHANNEL_SETTINGS, ROLE_SETTINGS,
};
