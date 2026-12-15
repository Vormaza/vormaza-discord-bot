// Server boosts: when someone boosts, ChatVM thanks them in the general channel with a line written by Claude
// (a fixed line if the AI fails), says when the server reaches a new level, and remembers each member's
// boosts for /profil. Discord's own "boosted the server" notice is the trigger; when an admin hid those
// notices, the member's boost start is used instead.
const { GuildSystemChannelFlags, MessageType } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getSetting, setSetting, getGuildChannel } = require('../guildSettings');
const { writeLine } = require('../aiWriter');

const BOOST_TYPES = new Map([
  [MessageType.GuildBoost, 0],
  [MessageType.GuildBoostTier1, 1],
  [MessageType.GuildBoostTier2, 2],
  [MessageType.GuildBoostTier3, 3],
]);
const DEDUPE_MS = 5 * 60 * 1000;

// guildId -> { users: { memberId: { count, first, last } } }
const store = createGuildStore('boosts.json', () => ({ users: {} }));
const lastThanked = new Map(); // `${guildId}:${memberId}` -> time

function isEnabled(guildId) {
  return getSetting(guildId, 'boostThanks') !== false;
}

async function setEnabled(guildId, enabled) {
  await setSetting(guildId, 'boostThanks', enabled ? true : false);
}

function isBoostMessage(message) {
  return Boolean(message.guildId) && BOOST_TYPES.has(message.type);
}

// A member's boosts so far: { count, first, last } or null
function boostInfo(guildId, memberId) {
  return store.get(guildId).users[memberId] ?? null;
}

async function record(guildId, memberId, count) {
  const data = store.get(guildId);
  const now = Date.now();
  const entry = data.users[memberId] ?? { count: 0, first: now, last: now };
  entry.count += count;
  entry.last = now;
  data.users[memberId] = entry;
  await store.save(guildId);
  return entry;
}

const LEVEL_PERKS = {
  1: 'emoji & stiker lebih banyak, kualitas suara 128kbps',
  2: 'kualitas suara 256kbps, upload lebih besar, banner server',
  3: 'kualitas suara 384kbps, link custom, upload paling besar',
};

async function thank({ guild, member, count = 1, level = 0, replyTo = null }) {
  const key = `${guild.id}:${member.id}`;
  if (Date.now() - (lastThanked.get(key) ?? 0) < DEDUPE_MS) return;
  lastThanked.set(key, Date.now());

  const entry = await record(guild.id, member.id, count);
  if (!isEnabled(guild.id)) return;
  const channel = getGuildChannel(guild.client, guild.id, 'generalChannelId');
  if (!channel) return;

  await guild.fetch().catch(() => {}); // fresh boost count and level
  const total = guild.premiumSubscriptionCount ?? null;
  const line = await writeLine({
    serverName: guild.name,
    task: 'Tulis ucapan terima kasih yang hangat dan santai untuk member yang baru saja boost server: 1-2 kalimat, boleh 1-2 emoji. '
      + 'Kalau ini bukan boost pertamanya, sebut bahwa dia setia dukung server. Jangan lebay, jangan minta orang lain ikut boost.',
    facts: {
      server: guild.name,
      boost_kali_ini: count,
      total_boost_dari_member_ini: entry.count,
      total_boost_server: total,
      level_server: guild.premiumTier,
    },
    placeholders: ['{user}'],
    maxChars: 200,
    fallback: () => (entry.count > 1
      ? `Makasih lagi {user} udah boost ${guild.name}! Dukunganmu yang ke-${entry.count} ini berarti banget 💜`
      : `Makasih banyak {user} udah boost ${guild.name}! Dukunganmu berarti banget buat server ini 💜`),
  });

  const lines = [`💜 ${line.replace('{user}', `${member}`)}`];
  if (level) lines.push(`🎉 **${guild.name} naik ke Level ${level}!** Sekarang dapat ${LEVEL_PERKS[level]}.`);
  else if (total) lines.push(`-# ${guild.name} sekarang punya ${total} boost · Level ${guild.premiumTier}`);
  const payload = { content: lines.join('\n'), allowedMentions: { users: [member.id] } };

  if (replyTo && replyTo.channelId === channel.id) await replyTo.reply({ ...payload, allowedMentions: { ...payload.allowedMentions, repliedUser: false } });
  else await channel.send(payload);
  console.log(`💜 Thanked ${member.user.tag} for boosting ${guild.name}`);
}

// Discord's "X boosted the server" notice (content is the number of boosts when more than one)
async function handleBoostMessage(message) {
  const member = message.member ?? await message.guild.members.fetch(message.author.id).catch(() => null);
  if (!member) return;
  await thank({
    guild: message.guild,
    member,
    count: Math.max(1, Number.parseInt(message.content, 10) || 1),
    level: BOOST_TYPES.get(message.type),
    replyTo: message,
  });
}

// Only used when the server hides Discord's boost notices (otherwise the notice above is the trigger)
async function handleMemberUpdate(oldMember, newMember) {
  if (oldMember.partial || oldMember.premiumSince || !newMember.premiumSince) return;
  const { guild } = newMember;
  const noticesShown = guild.systemChannelId
    && !guild.systemChannelFlags?.has(GuildSystemChannelFlags.SuppressPremiumSubscriptions);
  if (noticesShown) return;
  await thank({ guild, member: newMember });
}

module.exports = {
  isEnabled,
  setEnabled,
  isBoostMessage,
  handleBoostMessage,
  handleMemberUpdate,
  boostInfo,
};
