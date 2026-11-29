// Per-server running numbers (#1, #2, ...) for items kept in one shared file (events, giveaways,
// reminders), so one server never sees gaps caused by another. YoiGan continues the old shared
// counter, so existing numbers and buttons keep working.
const { YOIGAN_GUILD_ID } = require('./config');

function takeId(data, guildId) {
  const key = guildId ?? 'dm';
  data.nextIdByGuild ??= {};
  const next = data.nextIdByGuild[key] ?? (key === YOIGAN_GUILD_ID ? (data.nextId ?? 1) : 1);
  data.nextIdByGuild[key] = next + 1;
  return next;
}

// Undo takeId when creating the item failed
function releaseId(data, guildId) {
  const key = guildId ?? 'dm';
  if (data.nextIdByGuild?.[key] > 1) data.nextIdByGuild[key] -= 1;
}

module.exports = { takeId, releaseId };
