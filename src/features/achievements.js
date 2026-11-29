// Achievements (lencana): earned automatically from chat, voice, awards, and minigames.
// New badges are announced in #general; all badges show in /lencana and /profil.
// Earned badges are saved to data/achievements.json.
const { EmbedBuilder, MessageFlags } = require('discord.js');
const { loadJson, saveJson } = require('../storage');
const { YOIGAN_GUILD_ID, WELCOME_CHANNEL_ID } = require('../config');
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
  { id: 'loyal', emoji: '🎂', name: 'Setia di YoiGan', tiers: [1, 3, 5], stat: (s) => s.years, format: (n) => `${n} tahun`, silent: true },
];

const data = loadJson(DATA_FILE, { earned: {} }); // userId -> ["chat:0", "voice:1", ...]
let saveTimer = null;

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveJson(DATA_FILE, data).catch((error) => console.error('Error saving achievements:', error.message));
  }, 5000);
}

function getStats(userId, member) {
  // Required here (not at the top) to avoid circular requires
  const activity = require('./activity');
  const games = require('./games');
  const allTime = activity.getAllTimeStats(userId);
  const minigames = games.getMinigameStats(userId);
  const streaks = require('./streaks').getStreakStats(userId);

  let years = 0;
  if (member?.joinedTimestamp) {
    const joined = getWibParts(member.joinedTimestamp);
    const now = getWibParts();
    years = now.year - joined.year - (now.month < joined.month || (now.month === joined.month && now.day < joined.day) ? 1 : 0);
  }

  return {
    messages: allTime.messages,
    voiceMinutes: allTime.voiceMinutes,
    motwWins: activity.getMotwStats(userId).wins,
    motmWins: activity.getMotmWins(userId),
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

// Awards any new badges. Called after activity changes; cheap enough to run often.
function checkAchievements(client, user, member) {
  if (!user || user.bot) return;
  if (member?.guild && member.guild.id !== YOIGAN_GUILD_ID) return;

  const stats = getStats(user.id, member);
  const earned = new Set(data.earned[user.id] ?? []);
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

  if (earned.size === (data.earned[user.id]?.length ?? 0)) return;
  data.earned[user.id] = [...earned];
  scheduleSave();

  if (!fresh.length) return;
  const channel = client.channels.cache.get(WELCOME_CHANNEL_ID);
  const lines = fresh.map(({ achievement, tier }) => (
    `**${badgeLabel(achievement, tier)}**: ${achievement.format(achievement.tiers[tier])}`
  ));
  channel?.send({
    content: `🏅 Selamat ${user}! Kamu dapat lencana baru:\n${lines.join('\n')}`,
    allowedMentions: { users: [user.id] },
  }).catch((error) => console.error('Error announcing achievement:', error.message));
}

// "🥇💬 🥈🎙️" for /profil
function getBadgeSummary(userId) {
  const earned = new Set(data.earned[userId] ?? []);
  return ACHIEVEMENTS
    .map((a) => {
      const best = [2, 1, 0].find((t) => earned.has(`${a.id}:${t}`));
      return best === undefined ? null : `${TIER_EMOJI[best]}${a.emoji}`;
    })
    .filter(Boolean)
    .join(' ');
}

async function handleLencana(interaction) {
  if (interaction.guildId !== YOIGAN_GUILD_ID) {
    await interaction.reply({ content: 'Lencana cuma ada di server YoiGan!.', flags: MessageFlags.Ephemeral });
    return;
  }

  const user = interaction.options.getUser('member') ?? interaction.user;
  const member = interaction.options.getMember('member') ?? (user.id === interaction.user.id ? interaction.member : null);
  checkAchievements(interaction.client, user, member); // catch up before showing
  const stats = getStats(user.id, member);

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
    .setFooter({ text: 'Pesan dan voice dihitung sejak fitur lencana aktif (28 Nov 2026)' });

  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

// Best tier per achievement, for the profile card: [{ achievement, tier }]
function getEarnedBadges(userId) {
  const earned = new Set(data.earned[userId] ?? []);
  return ACHIEVEMENTS
    .map((achievement) => ({ achievement, tier: [2, 1, 0].find((t) => earned.has(`${achievement.id}:${t}`)) }))
    .filter((b) => b.tier !== undefined);
}

module.exports = { checkAchievements, getBadgeSummary, getEarnedBadges, handleLencana, getStats, ACHIEVEMENTS, tierReached, TIER_NAMES };
