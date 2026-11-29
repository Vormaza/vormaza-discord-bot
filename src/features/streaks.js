// /daily and /weekly check-ins with streaks. Missing a day (or a week) resets the streak.
// Daily check-ins get a short AI "ramalan"; weekly ones show the member's week so far.
// Per server (data/guilds/<id>/streaks.json); best streaks feed the achievements.
const { EmbedBuilder, MessageFlags } = require('discord.js');
const { createGuildStore } = require('../storage');
const { generateText, logApiError } = require('../ai');
const { getDisplayName, getRandomItem } = require('../utils');
const { getWibDateKey, getWibParts, wibToTimestamp, discordTime, DAY_MS } = require('../time');

const DATA_FILE = 'streaks.json';
const WEEK_MS = 7 * DAY_MS;

const fortunePrompt = (serverName) => `Kamu ChatVM, bot server Discord Indonesia "${serverName}".
Tulis "ramalan hari ini" untuk satu member: 1–2 kalimat santai, lucu, positif, bertema gaming atau nongkrong.
Jangan cringe, jangan pakai tanda kutip, jangan menyebut dirimu AI. Bahasa Indonesia gaul yang wajar.`;

// Used when the AI is unavailable
const FALLBACK_FORTUNES = [
  'Hari ini RNG lagi berpihak sama kamu. Gas ranked.',
  'Ada teman yang bakal ngajak mabar. Jangan ditolak.',
  'Hari yang cocok buat nyelesaiin backlog game.',
  'Win streak menantimu, asal jangan lupa makan.',
  'Hari ini kamu bakal nemu loot bagus. Di game ya, bukan di kulkas.',
];

const store = createGuildStore(DATA_FILE, () => ({ users: {} }));

function getUser(guildId, userId) {
  const data = store.get(guildId);
  data.users[userId] ??= {
    daily: { last: null, current: 0, best: 0, total: 0 },
    weekly: { last: null, current: 0, best: 0, total: 0 },
  };
  return data.users[userId];
}

function save(guildId) {
  return store.save(guildId).catch((error) => console.error('Error saving streaks:', error.message));
}

const weekKey = (timestamp = Date.now()) => require('./activity').getWeekKey(timestamp);

// Claims `period` ('daily' | 'weekly'). Returns null if already claimed this period.
function claim(entry, currentKey, previousKey) {
  if (entry.last === currentKey) return null;
  const continued = entry.last === previousKey;
  const lost = !continued && entry.current > 1 ? entry.current : 0;
  entry.current = continued ? entry.current + 1 : 1;
  entry.best = Math.max(entry.best, entry.current);
  entry.total += 1;
  entry.last = currentKey;
  return { lost };
}

function nextDailyReset() {
  const { year, month, day } = getWibParts();
  return wibToTimestamp(year, month, day) + DAY_MS;
}

function nextWeeklyReset() {
  return require('./activity').getWeekStart() + WEEK_MS;
}

function streakFlames(n) {
  if (n >= 100) return '🔥🔥🔥';
  if (n >= 30) return '🔥🔥';
  if (n >= 3) return '🔥';
  return '✨';
}

async function getFortune(name, serverName) {
  try {
    const text = await generateText({ system: fortunePrompt(serverName), content: `Nama member: ${name}`, maxTokens: 2048 });
    if (text) return text.slice(0, 300);
  } catch (error) {
    logApiError('daily fortune', error);
  }
  return getRandomItem(FALLBACK_FORTUNES);
}

async function checkGuild(interaction) {
  if (interaction.guildId) return true;
  await interaction.reply({ content: 'Check-in cuma bisa di server.', flags: MessageFlags.Ephemeral });
  return false;
}

async function handleDaily(interaction) {
  if (!(await checkGuild(interaction))) return;
  const entry = getUser(interaction.guildId, interaction.user.id).daily;
  const today = getWibDateKey();
  if (entry.last === today) {
    await interaction.reply({
      content: `Kamu sudah check-in hari ini (streak **${entry.current} hari** ${streakFlames(entry.current)}). Balik lagi ${discordTime(nextDailyReset(), 'R')}.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  // Answer "thinking" first; the streak only counts once the reply can actually be sent
  await interaction.deferReply();
  const result = claim(entry, today, getWibDateKey(Date.now() - DAY_MS));
  await save(interaction.guildId);

  const name = getDisplayName(interaction.member, interaction.user);
  const fortune = await getFortune(name, interaction.guild?.name ?? 'Discord');
  const embed = new EmbedBuilder()
    .setColor(0xf39c12)
    .setAuthor({ name: `Check-in harian ${name}`, iconURL: interaction.user.displayAvatarURL() })
    .setDescription(`${streakFlames(entry.current)} Streak **${entry.current} hari**${entry.current === entry.best && entry.current > 1 ? ' (rekor baru!)' : ''}\n\n🔮 **Ramalan hari ini**\n${fortune}`)
    .setFooter({ text: `Rekor ${entry.best} hari • ${entry.total}x check-in${result.lost ? ` • streak ${result.lost} hari sebelumnya putus` : ''}` });

  await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
  require('./achievements').checkAchievements(interaction.client, interaction.user, interaction.member);
}

async function handleWeekly(interaction) {
  if (!(await checkGuild(interaction))) return;
  const entry = getUser(interaction.guildId, interaction.user.id).weekly;
  const result = claim(entry, weekKey(), weekKey(Date.now() - WEEK_MS));

  if (!result) {
    await interaction.reply({
      content: `Kamu sudah check-in minggu ini (streak **${entry.current} minggu**). Minggu baru mulai ${discordTime(nextWeeklyReset(), 'R')}.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await save(interaction.guildId);

  const name = getDisplayName(interaction.member, interaction.user);
  const week = require('./activity').getMotwStats(interaction.guildId, interaction.user.id);
  const rank = week.weekRank ? `#${week.weekRank} dari ${week.weekRankedCount}` : 'belum masuk peringkat';
  const embed = new EmbedBuilder()
    .setColor(0x9b59b6)
    .setAuthor({ name: `Check-in mingguan ${name}`, iconURL: interaction.user.displayAvatarURL() })
    .setDescription(`${streakFlames(entry.current)} Streak **${entry.current} minggu**${entry.current === entry.best && entry.current > 1 ? ' (rekor baru!)' : ''}`)
    .addFields({
      name: '📊 Minggu ini sejauh ini',
      value: `💬 ${week.weekMessages} pesan • 🎙️ ${week.weekVoice} voice\n🏆 Member of the Week: ${rank} (${week.weekScore} poin)`,
    })
    .setFooter({ text: `Rekor ${entry.best} minggu • ${entry.total}x check-in${result.lost ? ` • streak ${result.lost} minggu sebelumnya putus` : ''}` });

  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
  require('./achievements').checkAchievements(interaction.client, interaction.user, interaction.member);
}

// Current streak only counts if it hasn't already lapsed
function getStreakStats(guildId, userId) {
  const user = store.get(guildId).users[userId];
  const daily = user?.daily;
  const weekly = user?.weekly;
  const dailyAlive = daily && [getWibDateKey(), getWibDateKey(Date.now() - DAY_MS)].includes(daily.last);
  const weeklyAlive = weekly && [weekKey(), weekKey(Date.now() - WEEK_MS)].includes(weekly.last);
  return {
    dailyCurrent: dailyAlive ? daily.current : 0,
    dailyBest: daily?.best ?? 0,
    dailyTotal: daily?.total ?? 0,
    weeklyCurrent: weeklyAlive ? weekly.current : 0,
    weeklyBest: weekly?.best ?? 0,
    weeklyTotal: weekly?.total ?? 0,
  };
}

module.exports = { handleDaily, handleWeekly, getStreakStats, claim };
