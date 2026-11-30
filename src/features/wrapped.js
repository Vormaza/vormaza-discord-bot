// Wrapped: a year-in-review, per server.
// - /wrapped [member] [tahun]: a member's year in this server (messages, voice, best month, top song, awards) + an AI nickname
// - Server Wrapped: posted in the server's general channel on 31 December at 20:00 WIB
const { EmbedBuilder, MessageFlags } = require('discord.js');
const { createGuildStore } = require('../storage');
const { generateJson, logApiError } = require('../ai');
const { getSetting, getGuildChannel, allGuildIds } = require('../guildSettings');
const { getDisplayName, truncate } = require('../utils');
const { getWibParts, MONTH_NAMES } = require('../time');
const activity = require('./activity');

const STATE_FILE = 'wrapped.json';
const SERVER_WRAPPED_HOUR_WIB = 20;
const TICK_MS = 60 * 1000;
const FIRST_YEAR = 2026; // stats are recorded from 28 Nov 2026

const formatNumber = (n) => n.toLocaleString('id-ID');
const formatHours = (minutes) => `${formatNumber(Math.round(minutes / 60))} jam`;
const monthName = (mm) => MONTH_NAMES[Number(mm) - 1];

const memberPrompt = (serverName) => `Kamu ChatVM, bot server Discord Indonesia "${serverName}". Buat "Wrapped" tahunan untuk satu member dari statistik JSON.
- nickname: julukan lucu 2–4 kata yang cocok dengan datanya (contoh gaya: "Penunggu Voice Malam", "Raja Trivia"). Jangan menghina.
- summary: 2 kalimat santai Bahasa Indonesia, sebut 1–2 angka paling menarik. Jangan cringe, jangan mengarang data.`;

const MEMBER_SCHEMA = {
  type: 'object',
  properties: { nickname: { type: 'string' }, summary: { type: 'string' } },
  required: ['nickname', 'summary'],
  additionalProperties: false,
};

const serverPrompt = (serverName) => `Kamu ChatVM, bot server Discord Indonesia "${serverName}". Tulis rangkuman akhir tahun untuk seluruh member.
Diberi statistik setahun dan daftar topik obrolan mingguan. Tulis 3–4 kalimat Bahasa Indonesia yang hangat dan santai:
apa yang paling diobrolin, momen/angka yang menonjol, dan ucapan terima kasih + semangat buat tahun depan.
Jangan cringe, jangan mengarang data, maksimal sekitar 700 karakter. Teks biasa tanpa judul.`;

const stateStore = createGuildStore(STATE_FILE, () => ({ lastServerYear: null }));

// The month with the highest activity score for a member's year entry
function bestMonth(entry) {
  const months = Object.entries(entry?.months ?? {});
  if (!months.length) return null;
  const [mm, stats] = months.sort((a, b) => activity.getScore(b[1]) - activity.getScore(a[1]))[0];
  return activity.getScore(stats) > 0 ? { name: monthName(mm), ...stats } : null;
}

function topEntry(counts) {
  const [name, count] = Object.entries(counts ?? {}).sort((a, b) => b[1] - a[1])[0] ?? [];
  return name ? { name, count } : null;
}

function yearRanking(yearData) {
  return Object.entries(yearData?.users ?? {})
    .map(([id, stats]) => ({ id, ...stats, score: activity.getScore(stats) }))
    .filter((e) => e.score > 0)
    .sort((a, b) => b.score - a.score);
}

function collectMemberStats(guildId, userId, year) {
  const yearData = activity.getYearData(guildId, String(year));
  const entry = yearData?.users?.[userId];
  if (!entry) return null;

  const ranking = yearRanking(yearData);
  const rank = ranking.findIndex((e) => e.id === userId) + 1;
  const topPercent = rank ? Math.max(1, Math.ceil((rank / ranking.length) * 100)) : null;

  return {
    year,
    name: entry.name,
    messages: entry.messages,
    voiceMinutes: entry.voiceMinutes,
    bestMonth: bestMonth(entry),
    topSong: topEntry(yearData.userSongs?.[userId]),
    songsRequested: Object.values(yearData.userSongs?.[userId] ?? {}).reduce((a, b) => a + b, 0),
    motwWins: activity.getHistory(guildId).filter((h) => h.userId === userId && h.week.startsWith(`${year}-`)).length,
    motmWins: activity.getMonthHistory(guildId).filter((h) => h.userId === userId && h.month.startsWith(`${year}-`)).length,
    minigamePoints: require('./games').getYearPoints(guildId, userId, year),
    dailyBest: require('./streaks').getStreakStats(guildId, userId).dailyBest,
    badges: require('./achievements').getEarnedBadges(guildId, userId).length,
    rank,
    rankedMembers: ranking.length,
    topPercent,
  };
}

function isYearFinished(year) {
  const now = getWibParts();
  return now.year > year || (now.month === 12 && now.day === 31 && now.hour >= SERVER_WRAPPED_HOUR_WIB);
}

async function handleWrapped(interaction) {
  const user = interaction.options.getUser('member') ?? interaction.user;
  const member = interaction.options.getMember('member') ?? (user.id === interaction.user.id ? interaction.member : null);
  const now = getWibParts();
  // Early January still shows last year's Wrapped by default
  const year = interaction.options.getInteger('tahun') ?? (now.month === 1 && now.day <= 15 ? now.year - 1 : now.year);
  const stats = collectMemberStats(interaction.guildId, user.id, year);

  if (!stats) {
    const note = year < FIRST_YEAR ? ` Data aktivitas baru dicatat sejak ${FIRST_YEAR}.` : '';
    await interaction.reply({
      content: `Belum ada data ${user.id === interaction.user.id ? 'kamu' : 'member itu'} di tahun ${year}.${note}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const limited = require('../aiLimits').checkMemberAi(interaction.guildId, interaction.user.id);
  if (limited) {
    await interaction.reply({ content: limited, flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply();
  let ai = null;
  try {
    ai = await generateJson({
      system: memberPrompt(interaction.guild.name),
      content: JSON.stringify({ ...stats, voiceHours: Math.round(stats.voiceMinutes / 60) }),
      schema: MEMBER_SCHEMA,
      maxTokens: 2048,
      effort: 'low',
    });
  } catch (error) {
    logApiError('wrapped', error);
  }

  const lines = [
    `💬 **${formatNumber(stats.messages)}** pesan • 🎙️ **${formatHours(stats.voiceMinutes)}** di voice`,
    stats.topPercent && `📈 Masuk **top ${stats.topPercent}%** member paling aktif (#${stats.rank} dari ${stats.rankedMembers})`,
    stats.bestMonth && `📅 Bulan paling aktif: **${stats.bestMonth.name}** (${formatNumber(stats.bestMonth.messages)} pesan)`,
    stats.topSong && `🎵 Lagu favorit: **${truncate(stats.topSong.name, 80)}** (diputar ${stats.topSong.count}x, total ${stats.songsRequested} request)`,
    (stats.motwWins || stats.motmWins) && `🏆 Member of the Week ${stats.motwWins}x • Member of the Month ${stats.motmWins}x`,
    stats.minigamePoints && `🎮 ${formatNumber(stats.minigamePoints)} poin minigame`,
    stats.dailyBest && `🔥 Rekor streak /daily: ${stats.dailyBest} hari`,
    stats.badges && `🏅 ${stats.badges} lencana terkumpul`,
  ].filter(Boolean);

  const embed = new EmbedBuilder()
    .setColor(0xe91e63)
    .setAuthor({ name: `${interaction.guild.name} Wrapped ${year}${isYearFinished(year) ? '' : ' (sejauh ini)'}`, iconURL: user.displayAvatarURL() })
    .setTitle(ai?.nickname ? `${getDisplayName(member, user)}: "${truncate(ai.nickname, 60)}"` : getDisplayName(member, user))
    .setDescription([ai?.summary && truncate(ai.summary, 400), lines.join('\n')].filter(Boolean).join('\n\n'))
    .setFooter({ text: 'Dihitung dari aktivitas di server ini • lihat punyamu dengan /wrapped' });

  await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function buildServerWrapped(client, guildId, year) {
  const yearData = activity.getYearData(guildId, String(year));
  if (!yearData) return null;

  const guild = client.guilds.cache.get(guildId);
  const serverName = guild?.name ?? 'server ini';
  const totals = yearData.totals ?? {};
  const ranking = yearRanking(yearData);
  const topSong = topEntry(yearData.songs);
  // Only channels everyone can see (a staff channel is never named in the public recap)
  const topChannel = topEntry(activity.publicChannelCounts(totals.channels, guild));
  const busiestHour = topEntry(totals.hours);
  const motw = activity.getHistory(guildId).filter((h) => h.week.startsWith(`${year}-`));
  const topics = Object.entries(activity.getWeeklyTopics(guildId))
    .filter(([week]) => week.startsWith(`${year}-`))
    .map(([, text]) => text);

  const medals = ['🥇', '🥈', '🥉', '4.', '5.'];
  const pad = (h) => String(Number(h) % 24).padStart(2, '0');
  const embed = new EmbedBuilder()
    .setColor(0xe91e63)
    .setTitle(`🎉 ${serverName} Wrapped ${year}`)
    .addFields(
      {
        name: `📊 Setahun di ${serverName}`,
        value: [
          `💬 ${formatNumber(totals.messages ?? 0)} pesan`,
          `🎙️ ${formatHours(totals.voiceMinutes ?? 0)} ngobrol di voice`,
          `👋 ${formatNumber(totals.joins ?? 0)} member baru${guild ? ` • sekarang ${formatNumber(guild.memberCount)} member` : ''}`,
          `👥 ${ranking.length} member aktif`,
        ].join('\n'),
        inline: true,
      },
      {
        name: '⭐ Paling-paling',
        value: [
          topChannel && `🔥 Channel teramai: <#${topChannel.name}>`,
          busiestHour && `⏰ Jam teramai: ${pad(busiestHour.name)}.00 WIB`,
          topSong && `🎵 Lagu terfavorit: **${truncate(topSong.name, 60)}** (${topSong.count}x)`,
          motw.length && `🏆 ${motw.length} minggu Member of the Week`,
        ].filter(Boolean).join('\n') || '-',
        inline: true,
      },
      {
        name: '👑 Member paling aktif',
        value: ranking.slice(0, 5).map((e, i) => `${medals[i]} <@${e.id}> • ${formatNumber(e.messages)} pesan, ${formatHours(e.voiceMinutes)} voice`).join('\n') || '-',
      },
    )
    .setFooter({ text: 'Cek Wrapped pribadimu dengan /wrapped' });

  try {
    const { summary } = await generateJson({
      system: serverPrompt(serverName),
      content: JSON.stringify({
        year,
        messages: totals.messages ?? 0,
        voiceHours: Math.round((totals.voiceMinutes ?? 0) / 60),
        newMembers: totals.joins ?? 0,
        activeMembers: ranking.length,
        topSong: topSong?.name ?? null,
        weeklyTopics: topics.map((t) => truncate(t, 600)).slice(-52),
      }),
      schema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false },
      maxTokens: 4096,
      effort: 'low',
    });
    if (summary) embed.setDescription(truncate(summary, 1500));
  } catch (error) {
    logApiError('server wrapped', error);
  }
  return embed;
}

async function checkServerWrapped(client) {
  const now = getWibParts();
  if (now.month !== 12 || now.day !== 31 || now.hour < SERVER_WRAPPED_HOUR_WIB) return;

  for (const guildId of allGuildIds(client)) {
    const state = stateStore.get(guildId);
    if (state.lastServerYear === now.year || !getSetting(guildId, 'generalChannelId')) continue;

    state.lastServerYear = now.year;
    await stateStore.save(guildId).catch(() => {});
    const embed = await buildServerWrapped(client, guildId, now.year);
    const channel = getGuildChannel(client, guildId, 'generalChannelId');
    if (!embed || !channel) continue;
    await channel.send({ content: `## 🎉 Rekap setahun ${channel.guild.name} sudah keluar!`, embeds: [embed], allowedMentions: { parse: [] } })
      .then(() => console.log(`🎉 Server Wrapped ${now.year} posted (${guildId})`))
      .catch((error) => console.error('Error posting server Wrapped:', error.message));
  }
}

function startWrapped(client) {
  setInterval(() => checkServerWrapped(client).catch(console.error), TICK_MS);
  checkServerWrapped(client).catch(console.error);
}

module.exports = { handleWrapped, startWrapped, buildServerWrapped, collectMemberStats };
