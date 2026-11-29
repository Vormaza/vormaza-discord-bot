// Bump reminder: after a successful DISBOARD /bump, remind the channel 2 hours later
const { DISBOARD_BOT_ID, BUMP_INTERVAL_MS } = require('../config');
const { getGuildChannel, allGuildIds } = require('../guildSettings');

const reminderTimers = new Map(); // guildId -> timer (one reminder per server)

function isBumpSuccess(message) {
  if (message.author?.id !== DISBOARD_BOT_ID) return false;
  return message.embeds.some(
    (embed) => (embed.image?.url ?? '').includes('bot-command-image-bump')
      || /bump done/i.test(embed.description ?? ''),
  );
}

function getBumperId(message) {
  return message.interactionMetadata?.user?.id ?? message.interaction?.user?.id ?? null;
}

async function sendReminder(channel, bumperId) {
  reminderTimers.delete(channel.guildId);
  const mention = bumperId ? `<@${bumperId}> ` : '';
  try {
    await channel.send(`${mention}⏰ Udah 2 jam, server bisa di-bump lagi! Ketik \`/bump\` ya.`);
    console.log('🔔 Bump reminder sent');
  } catch (error) {
    console.error('Error sending bump reminder:', error.message);
  }
}

function scheduleReminder(channel, bumpedAt, bumperId) {
  clearTimeout(reminderTimers.get(channel.guildId));
  const delay = Math.max(0, bumpedAt + BUMP_INTERVAL_MS - Date.now());
  reminderTimers.set(channel.guildId, setTimeout(() => sendReminder(channel, bumperId), delay));
  console.log(`🔔 Bump reminder for ${channel.guild?.name ?? channel.guildId} in ${Math.round(delay / 60000)} min`);
}

// Called for every new message. Returns true if it was a DISBOARD bump.
function handleBumpMessage(message) {
  if (!isBumpSuccess(message)) return false;
  scheduleReminder(message.channel, message.createdTimestamp, getBumperId(message));
  return true;
}

// On startup: pick up each server's last bump so a restart doesn't lose the reminder
async function restoreBumpReminder(client) {
  for (const guildId of allGuildIds(client)) await restoreGuildBump(client, guildId);
}

async function restoreGuildBump(client, guildId) {
  try {
    const channel = getGuildChannel(client, guildId, 'bumpChannelId');
    if (!channel?.isTextBased()) return;

    const recent = await channel.messages.fetch({ limit: 50 });
    const lastBump = recent
      .filter(isBumpSuccess)
      .sort((a, b) => b.createdTimestamp - a.createdTimestamp)
      .first();
    if (!lastBump) return;

    const alreadyReminded = recent.some(
      (m) => m.author.id === client.user.id && m.createdTimestamp > lastBump.createdTimestamp,
    );
    if (alreadyReminded) return;

    scheduleReminder(channel, lastBump.createdTimestamp, getBumperId(lastBump));
  } catch (error) {
    console.error('Error restoring bump reminder:', error.message);
  }
}

module.exports = { handleBumpMessage, restoreBumpReminder };
