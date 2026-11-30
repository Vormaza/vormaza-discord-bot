// /afk: mark yourself away. When someone mentions you, the bot says you're AFK;
// the status clears automatically when you chat again. Per server (data/guilds/<id>/afk.json).
const { MessageFlags } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getDisplayName, truncate } = require('../utils');
const { discordTime } = require('../time');

const DATA_FILE = 'afk.json';
const NOTICE_COOLDOWN_MS = 60 * 1000; // per AFK person per channel, so a busy chat isn't spammed

const store = createGuildStore(DATA_FILE, () => ({ users: {} })); // users: userId -> { reason, since, name }
const lastNotice = new Map(); // `${channelId}:${userId}` -> timestamp

function save(guildId) {
  return store.save(guildId).catch((error) => console.error('Error saving AFK data:', error.message));
}

function formatDurationSince(since) {
  const minutes = Math.floor((Date.now() - since) / 60000);
  if (minutes < 1) return 'kurang dari semenit';
  if (minutes < 60) return `${minutes} menit`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} jam ${minutes % 60} menit`;
  return `${Math.floor(hours / 24)} hari ${hours % 24} jam`;
}

async function handleAfk(interaction) {
  const reason = truncate(interaction.options.getString('alasan')?.trim() || 'AFK', 200);
  const linkProblem = require('./guard').repostLinkProblem(reason);
  if (linkProblem) {
    await interaction.reply({ content: linkProblem, flags: MessageFlags.Ephemeral });
    return;
  }
  store.get(interaction.guildId).users[interaction.user.id] = {
    reason,
    since: Date.now(),
    name: getDisplayName(interaction.member, interaction.user),
  };
  await save(interaction.guildId);
  await interaction.reply({
    content: `💤 Oke, kamu sekarang AFK: **${reason}**. Status ini hilang otomatis begitu kamu chat lagi.`,
    allowedMentions: { parse: [] },
  });
}

// Called for every non-bot message (does not consume the message)
async function handleAfkMessage(message) {
  if (!message.guildId) return;
  const data = store.get(message.guildId);
  // The author is back
  const own = data.users[message.author.id];
  if (own) {
    delete data.users[message.author.id];
    save(message.guildId);
    await message.reply({
      content: `👋 Welcome back! Status AFK kamu dihapus (AFK selama ${formatDurationSince(own.since)}).`,
      allowedMentions: { repliedUser: false },
    }).catch(() => {});
  }

  // Someone mentioned (or replied to) an AFK person
  const mentioned = new Set(message.mentions.users.keys());
  if (message.mentions.repliedUser) mentioned.add(message.mentions.repliedUser.id);

  const notices = [];
  for (const userId of mentioned) {
    const afk = data.users[userId];
    if (!afk || userId === message.author.id) continue;

    const key = `${message.channelId}:${userId}`;
    if (Date.now() - (lastNotice.get(key) ?? 0) < NOTICE_COOLDOWN_MS) continue;
    lastNotice.set(key, Date.now());
    notices.push(`💤 **${afk.name}** lagi AFK: ${afk.reason} (sejak ${discordTime(afk.since, 'R')})`);
  }

  if (notices.length) {
    await message.reply({ content: notices.join('\n'), allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
  }
}

module.exports = { handleAfk, handleAfkMessage, formatDurationSince };
