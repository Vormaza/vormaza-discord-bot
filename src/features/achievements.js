// Achievements (lencana): earned automatically from chat, voice, awards, and minigames.
// New badges are announced in the server's general channel; all badges show in /lencana and /profil.
// Badges are per server (data/guilds/<id>/achievements.json): what you earn in one server stays there.
const { EmbedBuilder, MessageFlags } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getGuildChannel } = require('../guildSettings');
const { getDisplayName } = require('../utils');
const { getWibParts } = require('../time');

const DATA_FILE = 'achievements.json';
const TIER_NAMES = ['Perunggu', 'Perak', 'Emas'];
const TIER_EMOJI = ['🥉', '🥈', '🥇'];

const formatNumber = (n) => n.toLocaleString('id-ID');
const formatHours = (minutes) => `${formatNumber(Math.floor(minutes / 60))} jam`;

// stat(stats) -> number; tiers are the thresholds for Perunggu / Perak / Emas
const ACHIEVEMENTS = [
  { id: 'chat', emoji: '💬', name: 'Rajin Ngobrol', tiers: [100, 1000, 10000], stat: (s) => s.messages, format: (n) => `${formatNumber(n)} pesan` },
  { id: 'voice', emoji: '🎙️', name: 'Anak Voice', tiers: [600, 3000, 12000], stat: (s) => s.voiceMinutes, format: formatHours },
  { id: 'motw', emoji: '🏆', name: 'Member of the Week', tiers: [1, 3, 10], stat: (s) => s.motwWins, format: (n) => `${n}x menang` },
  { id: 'motm', emoji: '🗓️', name: 'Member of the Month', tiers: [1, 3, 6], stat: (s) => s.motmWins, format: (n) => `${n}x menang` },
  { id: 'quiz', emoji: '🧠', name: 'Otak Encer', tiers: [50, 250, 1000], stat: (s) => s.minigamePoints, format: (n) => `${formatNumber(n)} poin minigame` },
  { id: 'champ', emoji: '👑', name: 'Juara Minigame', tiers: [1, 3, 6], stat: (s) => s.championships, format: (n) => `${n}x juara bulanan` },
  { id: 'daily', emoji: '📅', name: 'Absen Rajin', tiers: [7, 30, 100], stat: (s) => s.dailyBest, format: (n) => `streak ${n} hari` },
  { id: 'weekly', emoji: '📆', name: 'Langganan Mingguan', tiers: [4, 12, 52], stat: (s) => s.weeklyBest, format: (n) => `streak ${n} minggu` },
  // Not announced: it comes from join dates, so many members would get it at once
  { id: 'loyal', emoji: '🎂', name: 'Member Setia', tiers: [1, 3, 5], stat: (s) => s.years, format: (n) => `${n} tahun`, silent: true },
];

const store = createGuildStore(DATA_FILE, () => ({ earned: {} })); // earned: userId -> ["chat:0", "voice:1", ...]
const saveTimers = new Map(); // guildId -> timer

function scheduleSave(guildId) {
  if (saveTimers.has(guildId)) return;
  saveTimers.set(guildId, setTimeout(() => {
    saveTimers.delete(guildId);
    store.save(guildId).catch((error) => console.error('Error saving achievements:', error.message));
  }, 5000));
}

// Saves badges right away (on shutdown), instead of waiting for the 5-second timer
async function flushAchievements() {
  const pending = [...saveTimers.entries()];
  for (const [guildId, timer] of pending) {
    clearTimeout(timer);
    saveTimers.delete(guildId);
    await store.save(guildId).catch((error) => console.error('Error saving achievements:', error.message));
  }
}

function getStats(guildId, userId, member) {
  // Required here (not at the top) to avoid circular requires
  const activity = require('./activity');
  const games = require('./games');
  const allTime = activity.getAllTimeStats(guildId, userId);
  const minigames = games.getMinigameStats(guildId, userId);
  const streaks = require('./streaks').getStreakStats(guildId, userId);

  let years = 0;
  if (member?.joinedTimestamp) {
    const joined = getWibParts(member.joinedTimestamp);
    const now = getWibParts();
    years = now.year - joined.year - (now.month < joined.month || (now.month === joined.month && now.day < joined.day) ? 1 : 0);
  }

  return {
    messages: allTime.messages,
    voiceMinutes: allTime.voiceMinutes,
    motwWins: activity.getMotwStats(guildId, userId).wins,
    motmWins: activity.getMotmWins(guildId, userId),
    minigamePoints: minigames.allTimePoints,
    championships: minigames.championships,
    dailyBest: streaks.dailyBest,
    weeklyBest: streaks.weeklyBest,
    years,
  };
}

// Highest tier index reached (-1 = none)
function tierReached(achievement, stats) {
  const value = achievement.stat(stats);
  return achievement.tiers.reduce((best, threshold, i) => (value >= threshold ? i : best), -1);
}

function badgeLabel(achievement, tier) {
  return `${TIER_EMOJI[tier]} ${achievement.emoji} ${achievement.name} (${TIER_NAMES[tier]})`;
}

// Badges a member has reached but not been given yet: { earned (full new set), fresh (to announce) }
function findNewBadges(guildId, userId, member) {
  const data = store.get(guildId);
  const stats = getStats(guildId, userId, member);
  const earned = new Set(data.earned[userId] ?? []);
  const fresh = [];
  for (const achievement of ACHIEVEMENTS) {
    const tier = tierReached(achievement, stats);
    for (let t = 0; t <= tier; t++) {
      const key = `${achievement.id}:${t}`;
      if (earned.has(key)) continue;
      earned.add(key);
      if (!achievement.silent && t === tier) fresh.push({ achievement, tier: t });
    }
  }
  return { earned, fresh, changed: earned.size !== (data.earned[userId]?.length ?? 0) };
}

const badgeLines = (fresh) => fresh.map(({ achievement, tier }) => (
  `**${badgeLabel(achievement, tier)}**: ${achievement.format(achievement.tiers[tier])}`
));

// While an award (Member of the Week/Month, minigame champion) is being posted, the winner's new badges
// are held back so they go inside that post instead of arriving as a separate message at the same time
const held = new Set();
const holdKey = (guildId, userId) => `${guildId}:${userId}`;
function holdBadges(guildId, userId) {
  held.add(holdKey(guildId, userId));
}
function releaseBadges(guildId, userId) {
  held.delete(holdKey(guildId, userId));
}

// The lines for badges the member would get now, without giving them yet (for an award post)
function previewBadgeLines(user, member) {
  const guildId = member?.guild?.id;
  if (!user || user.bot || !guildId) return [];
  return badgeLines(findNewBadges(guildId, user.id, member).fresh);
}

// Awards any new badges in the member's server. Called after activity changes; cheap enough to run often.
// announce: false gives the badges without a separate message (the caller already showed them).
function checkAchievements(client, user, member, { announce = true } = {}) {
  if (!user || user.bot) return;
  const guildId = member?.guild?.id;
  if (!guildId) return;
  if (announce && held.has(holdKey(guildId, user.id))) return; // the award post will show them

  const data = store.get(guildId);
  const { earned, fresh, changed } = findNewBadges(guildId, user.id, member);
  if (!changed) return;
  data.earned[user.id] = [...earned];
  scheduleSave(guildId);

  if (!announce || !fresh.length) return;
  const channel = getGuildChannel(client, guildId, 'generalChannelId');
  if (!channel) return;
  const lines = badgeLines(fresh);
  require('../aiWriter').writeLine({
    serverName: channel.guild.name,
    task: 'Tulis 1 kalimat pendek untuk memberi selamat karena member dapat lencana baru. Daftar lencananya ditampilkan terpisah di bawah, jadi jangan diulang semua.',
    facts: { lencana: fresh.map(({ achievement, tier }) => `${achievement.name} (${TIER_NAMES[tier]}): ${achievement.format(achievement.tiers[tier])}`) },
    placeholders: ['{user}'],
    maxChars: 140,
    fallback: () => 'Selamat {user}! Kamu dapat lencana baru:',
  })
    .then((line) => channel.send({
      content: `### 🏅 Lencana Baru\n${line.replace('{user}', `${user}`)}\n${lines.join('\n')}`,
      allowedMentions: { users: [user.id] },
    }))
    .catch((error) => console.error('Error announcing achievement:', error.message));
}

// "🥇💬 🥈🎙️" for /profil
function getBadgeSummary(guildId, userId) {
  const earned = new Set(store.get(guildId).earned[userId] ?? []);
  return ACHIEVEMENTS
    .map((a) => {
      const best = [2, 1, 0].find((t) => earned.has(`${a.id}:${t}`));
      return best === undefined ? null : `${TIER_EMOJI[best]}${a.emoji}`;
    })
    .filter(Boolean)
    .join(' ');
}

async function handleLencana(interaction) {
  const user = interaction.options.getUser('member') ?? interaction.user;
  const member = interaction.options.getMember('member') ?? (user.id === interaction.user.id ? interaction.member : null);
  if (!member) {
    await interaction.reply({ content: 'Member itu tidak ada di server ini.', flags: MessageFlags.Ephemeral });
    return;
  }
  checkAchievements(interaction.client, user, member); // catch up before showing
  const stats = getStats(interaction.guildId, user.id, member);

  const lines = ACHIEVEMENTS.map((a) => {
    const value = a.stat(stats);
    const tier = tierReached(a, stats);
    const status = tier >= 0 ? `${TIER_EMOJI[tier]} **${TIER_NAMES[tier]}**` : '🔒 Belum';
    const next = a.tiers[tier + 1];
    const progress = next ? ` • ${a.format(value)} / ${a.format(next)} menuju ${TIER_NAMES[tier + 1]}` : ' • ✨ Maksimal';
    return `${a.emoji} **${a.name}**: ${status}${progress}`;
  });

  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setAuthor({ name: `Lencana ${getDisplayName(member, user)}`, iconURL: user.displayAvatarURL() })
    .setDescription(lines.join('\n'))
    .setFooter({ text: 'Lencana dihitung per server • pesan dan voice dicatat sejak fitur ini aktif' });

  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

// Best tier per achievement, for the profile card: [{ achievement, tier }]
function getEarnedBadges(guildId, userId) {
  const earned = new Set(store.get(guildId).earned[userId] ?? []);
  return ACHIEVEMENTS
    .map((achievement) => ({ achievement, tier: [2, 1, 0].find((t) => earned.has(`${achievement.id}:${t}`)) }))
    .filter((b) => b.tier !== undefined);
}

module.exports = { checkAchievements, holdBadges, releaseBadges, previewBadgeLines, flushAchievements, getBadgeSummary, getEarnedBadges, handleLencana, getStats, ACHIEVEMENTS, tierReached, TIER_NAMES };
