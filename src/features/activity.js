// Member of the Week: tracks chat + voice activity per server and announces the most active
// member in the server's general channel every Monday 00:00 WIB (when Sunday turns into Monday).
// Also Member of the Month, monthly/yearly totals (reports, Wrapped), and "welcome back".
// Every server has its own data in data/guilds/<id>/activity.json; nothing is shared between servers.
const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getSetting, getGuildChannel, allGuildIds } = require('../guildSettings');
const { getDisplayName, getAuthorName, describeMessage, getRandomItem } = require('../utils');
const { getWibParts, getWibDateKey, formatMonthKey, discordTime } = require('../time');
const { generateText, logApiError, AIRefusalError } = require('../ai');
const { writeLine } = require('../aiWriter');
const { ACTIVITY_MESSAGE_COOLDOWN_MS, VOICE_MINUTES_PER_POINT, WELCOME_BACK_AFTER_MS } = require('../config');

// Loaded lazily to avoid a circular require (achievements reads stats from this module)
const checkAchievements = (...args) => require('./achievements').checkAchievements(...args);
const badges = () => require('./achievements');

const WELCOME_BACK_MESSAGES = [
  'Eh {user}, lama nggak kelihatan! Welcome back 👋',
  'Welcome back {user}! Apa kabar nih?',
  '{user} akhirnya muncul lagi 😄 Welcome back!',
  'Wah {user} balik lagi! Kangen nih 👋',
  'Welcome back, {user}! Banyak yang kelewat nih kayaknya 😄',
];

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000; // Asia/Jakarta, UTC+7 (no daylight saving)
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const TICK_MS = 60 * 1000;
const WEEKS_TO_KEEP = 5;
const LEADERBOARD_SIZE = 5;

const store = createGuildStore('activity.json', () => ({ weeks: {}, lastAnnouncedWeek: null }));
const dirtyGuilds = new Set();
const announcing = new Set(); // guildIds
const lastCountedMessage = new Map(); // `${guildId}:${userId}` -> timestamp

const markDirty = (guildId) => dirtyGuilds.add(guildId);

// ── Weeks (Monday 00:00 WIB → Sunday 23:59 WIB) ───────────

// UTC timestamp of the Monday 00:00 WIB that starts the week containing `timestamp`
function getWeekStart(timestamp = Date.now()) {
  const wib = new Date(timestamp + WIB_OFFSET_MS);
  const daysSinceMonday = (wib.getUTCDay() + 6) % 7;
  const mondayWib = Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate() - daysSinceMonday);
  return mondayWib - WIB_OFFSET_MS;
}

// e.g. "2026-11-23" (the Monday the week starts on)
function getWeekKey(timestamp = Date.now()) {
  return new Date(getWeekStart(timestamp) + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

function formatWeekPeriod(weekKey) {
  const start = Date.parse(`${weekKey}T00:00:00+07:00`);
  const format = (ts, withYear) => new Date(ts).toLocaleDateString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    ...(withYear && { year: 'numeric' }),
  });
  return `${format(start)} – ${format(start + 6 * 24 * 60 * 60 * 1000, true)}`;
}

// "2026-11" in WIB
function getMonthKey(timestamp = Date.now()) {
  return getWibDateKey(timestamp).slice(0, 7);
}

// ── Stats (all per server) ────────────────────────────────

// A week's data: per-user stats + server-wide totals for the weekly recap
function getWeek(data, weekKey) {
  data.weeks[weekKey] ??= { users: {} };
  data.weeks[weekKey].totals ??= { messages: 0, voiceMinutes: 0, channels: {}, hours: {} };
  return data.weeks[weekKey];
}

function getUserStats(data, weekKey, user, member) {
  const { users } = getWeek(data, weekKey);
  users[user.id] ??= { name: '', messages: 0, voiceMinutes: 0 };
  users[user.id].name = getDisplayName(member, user);
  return users[user.id];
}

// Long-term stats next to the weekly ones: per month (Member of the Month) and all-time (achievements)
function getLongTermStats(data, user, member) {
  const name = getDisplayName(member, user);
  data.allTime ??= {};
  data.months ??= {};
  const monthKey = getMonthKey();
  data.months[monthKey] ??= { users: {} };

  data.allTime[user.id] ??= { messages: 0, voiceMinutes: 0 };
  data.months[monthKey].users[user.id] ??= { name, messages: 0, voiceMinutes: 0 };
  data.months[monthKey].users[user.id].name = name;
  return [data.allTime[user.id], data.months[monthKey].users[user.id]];
}

// Server-wide totals per month (monthly report) and per year (Wrapped)
const emptyTotals = () => ({ messages: 0, voiceMinutes: 0, joins: 0, leaves: 0, channels: {}, hours: {} });

function getMonthTotals(data, monthKey = getMonthKey()) {
  data.months ??= {};
  data.months[monthKey] ??= { users: {} };
  data.months[monthKey].totals ??= emptyTotals();
  return data.months[monthKey].totals;
}

function getYear(data, year = getMonthKey().slice(0, 4)) {
  data.years ??= {};
  data.years[year] ??= { users: {}, totals: emptyTotals(), songs: {}, userSongs: {} };
  return data.years[year];
}

// Per-user yearly stats, with a per-month breakdown to find someone's most active month
function getYearUser(data, user, member) {
  const year = getYear(data);
  const entry = year.users[user.id] ??= { name: '', messages: 0, voiceMinutes: 0, months: {} };
  entry.name = getDisplayName(member, user);
  const month = getMonthKey().slice(5);
  entry.months[month] ??= { messages: 0, voiceMinutes: 0 };
  return entry;
}

function addMessage(data, user, member, weekKey) {
  getUserStats(data, weekKey, user, member).messages += 1;
  for (const stats of getLongTermStats(data, user, member)) stats.messages += 1;
  const yearUser = getYearUser(data, user, member);
  yearUser.messages += 1;
  yearUser.months[getMonthKey().slice(5)].messages += 1;
}

function addVoiceMinute(data, user, member, weekKey) {
  getUserStats(data, weekKey, user, member).voiceMinutes += 1;
  for (const stats of getLongTermStats(data, user, member)) stats.voiceMinutes += 1;
  const yearUser = getYearUser(data, user, member);
  yearUser.voiceMinutes += 1;
  yearUser.months[getMonthKey().slice(5)].voiceMinutes += 1;
  getWeek(data, weekKey).totals.voiceMinutes += 1;
  getMonthTotals(data).voiceMinutes += 1;
  getYear(data).totals.voiceMinutes += 1;
}

// Joins and leaves (from welcome.js) for the monthly report and Wrapped
function recordMemberChange(guildId, type) {
  const data = store.get(guildId);
  const key = type === 'join' ? 'joins' : 'leaves';
  getMonthTotals(data)[key] += 1;
  getYear(data).totals[key] += 1;
  markDirty(guildId);
}

// Songs requested with /musik (for Wrapped)
function recordSongPlay(guildId, user, title) {
  const year = getYear(store.get(guildId));
  year.songs[title] = (year.songs[title] ?? 0) + 1;
  year.userSongs[user.id] ??= {};
  year.userSongs[user.id][title] = (year.userSongs[user.id][title] ?? 0) + 1;
  markDirty(guildId);
}

function getAllTimeStats(guildId, userId) {
  return store.get(guildId).allTime?.[userId] ?? { messages: 0, voiceMinutes: 0 };
}

// Greets someone who chats again after a long time away (replies to their message)
function maybeWelcomeBack(data, message, now) {
  data.lastSeen ??= {};
  const lastSeen = data.lastSeen[message.author.id];
  data.lastSeen[message.author.id] = now;
  if (!lastSeen || now - lastSeen < WELCOME_BACK_AFTER_MS) return;

  const text = getRandomItem(WELCOME_BACK_MESSAGES).replace('{user}', `${message.author}`);
  message.reply({ content: text, allowedMentions: { users: [message.author.id], repliedUser: false } })
    .catch((error) => console.error('Error sending welcome back:', error.message));
}

function getScore(stats) {
  return stats.messages + Math.floor(stats.voiceMinutes / VOICE_MINUTES_PER_POINT);
}

function rank(users) {
  return Object.entries(users ?? {})
    .map(([id, stats]) => ({ id, ...stats, score: getScore(stats) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.messages - a.messages);
}

function getRanking(guildId, weekKey) {
  return rank(store.get(guildId).weeks[weekKey]?.users);
}

function formatVoice(minutes) {
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}j ${minutes % 60}m` : `${minutes}m`;
}

// Counts a chat message: every message for the server recap, but for a member's score
// at most once per minute per user (to keep spam from winning)
function trackMessage(message) {
  const { guildId } = message;
  if (!guildId) return;
  const data = store.get(guildId);

  const now = Date.now();
  const weekKey = getWeekKey(now);
  const { totals } = getWeek(data, weekKey);
  const hour = getWibParts(now).hour;
  for (const t of [totals, getMonthTotals(data), getYear(data).totals]) {
    t.messages += 1;
    t.channels[message.channelId] = (t.channels[message.channelId] ?? 0) + 1;
    t.hours[hour] = (t.hours[hour] ?? 0) + 1;
  }
  markDirty(guildId);

  maybeWelcomeBack(data, message, now);

  if ((getSetting(guildId, 'activityExcludedChannelIds') ?? []).includes(message.channelId)) return;
  const cooldownKey = `${guildId}:${message.author.id}`;
  if (now - (lastCountedMessage.get(cooldownKey) ?? 0) < ACTIVITY_MESSAGE_COOLDOWN_MS) return;
  lastCountedMessage.set(cooldownKey, now);

  addMessage(data, message.author, message.member, weekKey);
  checkAchievements(message.client, message.author, message.member);
}

// Every minute: +1 voice minute for each person in voice who is actually hanging out
// (at least 2 people in the channel, not deafened, not in the AFK channel)
function trackVoiceMinute(client) {
  const weekKey = getWeekKey();
  for (const guild of client.guilds.cache.values()) {
    for (const channel of guild.channels.cache.values()) {
      if (!channel.isVoiceBased() || channel.id === guild.afkChannelId) continue;

      const humans = channel.members.filter((m) => !m.user.bot);
      if (humans.size < 2) continue;

      const data = store.get(guild.id);
      for (const member of humans.values()) {
        if (member.voice.selfDeaf || member.voice.serverDeaf) continue;
        addVoiceMinute(data, member.user, member, weekKey);
        markDirty(guild.id);
        checkAchievements(client, member.user, member);
      }
    }
  }
}

async function saveActivity() {
  for (const guildId of [...dirtyGuilds]) {
    dirtyGuilds.delete(guildId);
    try {
      await store.save(guildId);
    } catch (error) {
      dirtyGuilds.add(guildId);
      console.error('Error saving activity data:', error.message);
    }
  }
}

// ── Weekly recap ──────────────────────────────────────────

function getTopKey(counts) {
  const entries = Object.entries(counts ?? {});
  if (!entries.length) return null;
  return entries.sort((a, b) => b[1] - a[1])[0];
}

// Message counts of channels everyone can see (staff-only channels are never named publicly)
function publicChannelCounts(counts, guild) {
  if (!guild) return counts;
  const everyone = guild.roles.everyone;
  return Object.fromEntries(Object.entries(counts ?? {}).filter(([id]) => {
    const channel = guild.channels.cache.get(id);
    return channel?.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel);
  }));
}

function buildRecapEmbed(guildId, weekKey, ranking, guild = null) {
  const totals = getWeek(store.get(guildId), weekKey).totals;
  const lines = [
    `💬 **${totals.messages.toLocaleString('id-ID')}** pesan`,
    `🎙️ **${formatVoice(totals.voiceMinutes)}** total waktu di voice`,
    `👥 **${ranking.length}** member aktif`,
  ];

  const topChannel = getTopKey(publicChannelCounts(totals.channels, guild));
  if (topChannel) lines.push(`🔥 Channel paling ramai: <#${topChannel[0]}> (${topChannel[1]} pesan)`);

  const topHour = getTopKey(totals.hours);
  if (topHour) {
    const hour = Number(topHour[0]);
    const pad = (h) => String(h % 24).padStart(2, '0');
    lines.push(`⏰ Jam paling ramai: ${pad(hour)}.00–${pad(hour + 1)}.00 WIB`);
  }

  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('📊 Rekap Minggu Ini')
    .setDescription(lines.join('\n'));
}

// ── "Minggu ini ngobrolin apa?" ───────────────────────────

const TOPICS_MAX_PAGES = 15; // up to 1500 messages from the general channel
const TOPICS_MIN_MESSAGES = 20;
const topicsPrompt = (serverName) => `Kamu merangkum topik obrolan seminggu di channel umum server Discord "${serverName}".
- Tulis 3-5 poin singkat (pakai "- ") tentang topik yang paling ramai dibahas, dalam Bahasa Indonesia yang santai.
- Fokus ke topiknya. Jangan sebut detail pribadi atau info sensitif tentang member, dan jangan pakai mention.
- Rangkum hanya yang benar-benar ada di obrolan, jangan mengarang.
- Maksimal sekitar 600 karakter, tanpa judul.`;

// AI summary of what the general channel talked about during the week (null if too quiet or on error)
async function buildTopicsEmbed(channel, weekKey) {
  const weekStart = Date.parse(`${weekKey}T00:00:00+07:00`);
  const weekEnd = weekStart + WEEK_MS;

  try {
    const lines = [];
    let before;
    for (let page = 0; page < TOPICS_MAX_PAGES; page++) {
      const batch = await channel.messages.fetch({ limit: 100, ...(before && { before }) });
      if (!batch.size) break;

      for (const message of batch.values()) {
        if (message.author.bot || message.createdTimestamp < weekStart || message.createdTimestamp >= weekEnd) continue;
        const text = describeMessage(message, 200);
        if (text) lines.push(`${getAuthorName(message)}: ${text}`);
      }

      const oldest = batch.last();
      if (oldest.createdTimestamp < weekStart) break;
      before = oldest.id;
    }

    if (lines.length < TOPICS_MIN_MESSAGES) return null;

    const topics = await generateText({
      system: topicsPrompt(channel.guild.name),
      content: `Obrolan minggu ini (${lines.length} pesan):\n\n<chat>\n${lines.reverse().join('\n')}\n</chat>`,
      maxTokens: 4096,
    });
    if (!topics) return null;

    return new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle(`💬 Minggu ini ${channel.guild.name} ngobrolin…`)
      .setDescription(topics.slice(0, 2500)); // the whole post must stay under Discord's 6000-character limit
  } catch (error) {
    if (!(error instanceof AIRefusalError)) logApiError('weekly topics', error);
    return null;
  }
}

// ── /aktivitas ────────────────────────────────────────────

async function handleAktivitas(interaction) {
  const { guildId } = interaction;
  const targetUser = interaction.options.getUser('member') ?? interaction.user;
  const targetMember = interaction.options.getMember('member') ?? interaction.member;
  const weekKey = getWeekKey();
  const ranking = getRanking(guildId, weekKey);
  const position = ranking.findIndex((entry) => entry.id === targetUser.id);
  const stats = store.get(guildId).weeks[weekKey]?.users[targetUser.id] ?? { messages: 0, voiceMinutes: 0 };
  const name = getDisplayName(targetMember, targetUser);

  const medals = ['🥇', '🥈', '🥉'];
  const standings = ranking.slice(0, LEADERBOARD_SIZE).map((entry, i) => (
    `${medals[i] ?? `**${i + 1}.**`} <@${entry.id}> — **${entry.score}** poin`
  ));

  const nextAnnouncement = getWeekStart() + WEEK_MS;
  const announced = getSetting(guildId, 'generalChannelId')
    ? `Member of the Week diumumkan ${discordTime(nextAnnouncement, 'R')}.`
    : 'Pengumuman Member of the Week belum aktif di server ini (admin bisa atur channel umum di `/pengaturan`).';
  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle(`📊 Aktivitas ${name} minggu ini`)
    .setThumbnail(targetUser.displayAvatarURL())
    .setDescription(
      `**Peringkat:** ${position >= 0 ? `#${position + 1} dari ${ranking.length}` : 'belum masuk peringkat'}\n`
      + `**Skor:** ${getScore(stats)} poin\n`
      + `💬 ${stats.messages} pesan • 🎙️ ${formatVoice(stats.voiceMinutes)} voice\n\n`
      + `**Klasemen sementara**\n${standings.join('\n') || 'Belum ada yang aktif minggu ini.'}\n\n${announced}`,
    )
    .setFooter({
      text: `Skor: 1 poin per pesan (maks 1 per menit) + 1 poin per ${VOICE_MINUTES_PER_POINT} menit di voice`,
    });

  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

// ── Hall of Fame ──────────────────────────────────────────

// Member of the Week winners of a server, oldest first
function getHistory(guildId) {
  return [...(store.get(guildId).history ?? [])].sort((a, b) => a.week.localeCompare(b.week));
}

// For /profil: how often a member won, and their activity this week
function getMotwStats(guildId, userId) {
  const wins = getHistory(guildId).filter((h) => h.userId === userId);
  const weekKey = getWeekKey();
  const ranking = getRanking(guildId, weekKey);
  const stats = store.get(guildId).weeks[weekKey]?.users[userId] ?? { messages: 0, voiceMinutes: 0 };
  return {
    wins: wins.length,
    lastWinWeek: wins.at(-1)?.week ?? null,
    weekScore: getScore(stats),
    weekMessages: stats.messages,
    weekVoice: formatVoice(stats.voiceMinutes),
    weekRank: ranking.findIndex((e) => e.id === userId) + 1, // 0 = not ranked
    weekRankedCount: ranking.length,
  };
}

async function handleHallOfFame(interaction) {
  const history = getHistory(interaction.guildId);

  if (!history.length) {
    const channelId = getSetting(interaction.guildId, 'generalChannelId');
    await interaction.reply(channelId
      ? `🏆 Belum ada Member of the Week. Pemenang pertama diumumkan ${discordTime(getWeekStart() + WEEK_MS, 'R')} di <#${channelId}>!`
      : '🏆 Belum ada Member of the Week di server ini.');
    return;
  }

  const recent = history.slice(-10).reverse().map((h) => (
    `**${formatWeekPeriod(h.week)}** — <@${h.userId}> (${h.score} poin)`
  ));

  const winCounts = {};
  for (const h of history) winCounts[h.userId] = (winCounts[h.userId] ?? 0) + 1;
  const medals = ['🥇', '🥈', '🥉'];
  const mostWins = Object.entries(winCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([id, count], i) => `${medals[i] ?? `**${i + 1}.**`} <@${id}> — ${count}x`);

  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle('🏛️ Hall of Fame — Member of the Week')
    .addFields(
      { name: 'Pemenang terbaru', value: recent.join('\n') },
      { name: 'Paling sering menang', value: mostWins.join('\n') },
    )
    .setFooter({ text: `Total ${history.length} minggu tercatat` });

  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

// ── Announcement ──────────────────────────────────────────

// Gives the role to the winner and takes it from last week's holder (only if the server set a role)
async function updateMotwRole(guild, winner) {
  const roleId = getSetting(guild.id, 'motwRoleId');
  if (!roleId) return;
  const role = guild.roles.cache.get(roleId);
  if (!role) {
    console.warn('Member of the Week role not found');
    return;
  }
  if (!role.editable) {
    console.warn('Cannot give Member of the Week role: the bot role must be above it in Server Settings → Roles');
    return;
  }

  await guild.members.fetch(); // make sure role.members is complete
  for (const member of role.members.values()) {
    if (member.id !== winner.id) await member.roles.remove(role, 'Member of the Week berganti');
  }
  if (!winner.roles.cache.has(role.id)) await winner.roles.add(role, 'Member of the Week');
}

async function announceWeek(client, guildId, weekKey) {
  const data = store.get(guildId);
  if (announcing.has(guildId) || (data.lastAnnouncedWeek && data.lastAnnouncedWeek >= weekKey)) return;
  announcing.add(guildId);

  try {
    const ranking = getRanking(guildId, weekKey);
    const channel = getGuildChannel(client, guildId, 'generalChannelId');

    if (!ranking.length || !channel) {
      console.log(`🏆 Member of the Week ${weekKey} (${guildId}): nothing to announce`);
    } else {
      const { guild } = channel;

      // The winner must still be in the server
      let winner = null;
      for (const entry of ranking) {
        winner = await guild.members.fetch(entry.id).catch(() => null);
        if (winner) break;
      }

      if (winner) {
        await updateMotwRole(guild, winner).catch((error) => {
          console.error('Error updating Member of the Week role:', error.message);
        });

        const medals = ['🥇', '🥈', '🥉'];
        const leaderboard = ranking.slice(0, LEADERBOARD_SIZE).map((entry, i) => (
          `${medals[i] ?? `**${i + 1}.**`} <@${entry.id}> — **${entry.score}** poin\n`
          + `　💬 ${entry.messages} pesan • 🎙️ ${formatVoice(entry.voiceMinutes)} voice`
        ));

        const embed = new EmbedBuilder()
          .setColor(0xf1c40f)
          .setTitle('📊 Klasemen')
          .setDescription(`**Periode:** ${formatWeekPeriod(weekKey)}\n\n${leaderboard.join('\n')}`)
          .setThumbnail(winner.displayAvatarURL())
          .setFooter({
            text: `Skor: 1 poin per pesan (maks 1 per menit) + 1 poin per ${VOICE_MINUTES_PER_POINT} menit di voice`,
          });

        const topicsEmbed = await buildTopicsEmbed(channel, weekKey);
        // Keep the topics for the yearly Wrapped summary
        if (topicsEmbed) {
          data.weeklyTopics ??= {};
          data.weeklyTopics[weekKey] = topicsEmbed.data.description;
        }
        const winnerEntry = ranking.find((e) => e.id === winner.id);
        const line = await writeLine({
          serverName: guild.name,
          task: 'Tulis ucapan selamat singkat (1-2 kalimat) untuk member yang jadi Member of the Week. Sebut 1 hal dari datanya kalau menarik.',
          facts: {
            poin: winnerEntry.score,
            pesan: winnerEntry.messages,
            menit_voice: winnerEntry.voiceMinutes,
            selisih_dengan_peringkat_2: ranking[1] ? winnerEntry.score - ranking[1].score : null,
            menang_sebelumnya: (data.history ?? []).filter((h) => h.userId === winner.id).length,
          },
          placeholders: ['{user}'],
          maxChars: 200,
          fallback: () => 'Selamat {user}, kamu **Member of the Week** minggu ini!',
        });
        // The new award badge goes inside this post. The win is recorded only once the post is sent,
        // so a failed send never leaks the badge as a separate message before the retry.
        data.history ??= [];
        const recorded = data.history.some((h) => h.week === weekKey);
        const newBadges = badges().previewBadgeLines(winner.user, winner, 'motw', { motwWins: recorded ? 0 : 1 });
        if (newBadges.length) embed.addFields({ name: '🏅 Lencana baru', value: newBadges.join('\n') });
        await channel.send({
          content: `## 🏆 Member of the Week\n${line.replace('{user}', `${winner}`)}`,
          embeds: [embed, buildRecapEmbed(guildId, weekKey, ranking, guild), topicsEmbed].filter(Boolean),
          allowedMentions: { users: [winner.id] },
        });
        console.log(`🏆 Member of the Week ${weekKey} (${guildId}): ${winner.user.tag}`);
        // Hall of Fame history (once per week, even after retries)
        if (!recorded) {
          data.history.push({
            week: weekKey,
            userId: winner.id,
            name: getDisplayName(winner, winner.user),
            score: winnerEntry.score,
            messages: winnerEntry.messages,
            voiceMinutes: winnerEntry.voiceMinutes,
          });
        }
        badges().commitBadges(winner.user, winner, 'motw');
      }
    }

    data.lastAnnouncedWeek = weekKey;
    const keep = Object.keys(data.weeks).sort().slice(-WEEKS_TO_KEEP);
    data.weeks = Object.fromEntries(keep.map((key) => [key, data.weeks[key]]));
    markDirty(guildId);
    await saveActivity();
  } catch (error) {
    console.error('Error announcing Member of the Week:', error);
  } finally {
    announcing.delete(guildId);
  }
}

async function announceWeekEverywhere(client, weekKey) {
  for (const guildId of allGuildIds(client)) await announceWeek(client, guildId, weekKey);
}

function scheduleNextAnnouncement(client) {
  const nextMonday = getWeekStart() + WEEK_MS;
  const delay = nextMonday - Date.now() + 5000; // a few seconds after midnight

  setTimeout(async () => {
    try {
      await announceWeekEverywhere(client, getWeekKey(nextMonday - 1)); // the week that just ended
    } catch (error) {
      console.error('Member of the Week run failed (the 15-minute check retries it):', error.message);
    } finally {
      scheduleNextAnnouncement(client);
    }
  }, delay);

  console.log(`📅 Member of the Week announcement in ${Math.round(delay / 3600000)} hours`);
}

// If the bot was offline at Monday 00:00, or the announcement failed, announce the missed week
// (checked on startup and every 15 minutes; gives up after a few failed tries and tells the owner)
const weekAttempts = new Map(); // `${guildId}:${weekKey}` -> failed tries
async function announceMissedWeeks(client) {
  const currentWeek = getWeekKey();
  for (const guildId of allGuildIds(client)) {
    const data = store.get(guildId);
    const missed = Object.keys(data.weeks)
      .filter((key) => key < currentWeek && (!data.lastAnnouncedWeek || key > data.lastAnnouncedWeek))
      .sort()
      .pop();
    if (!missed) continue;
    const key = `${guildId}:${missed}`;
    if ((weekAttempts.get(key) ?? 0) >= MAX_ATTEMPTS) continue;
    await announceWeek(client, guildId, missed);
    if (store.get(guildId).lastAnnouncedWeek !== missed) {
      weekAttempts.set(key, (weekAttempts.get(key) ?? 0) + 1);
      if (weekAttempts.get(key) >= MAX_ATTEMPTS) {
        require('./maintenance').reportProblem(`motw-${guildId}`, `Pengumuman Member of the Week ${missed} gagal terus. Cek izin bot di channel umum.`);
      }
    }
  }
}

// ── Member of the Month (announced on the 1st, 00:00 WIB) ──

// "2026-11" -> "2026-10"
function previousMonthOf(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

// Public monthly recap shown with the Member of the Month: tidy stats (compared with last month),
// a short AI comment, and what the server talked about (from the weekly topic summaries)
async function buildMonthRecapEmbed(guild, monthKey, ranking) {
  const data = store.get(guild.id);
  const totals = data.months?.[monthKey]?.totals;
  if (!totals) return null;
  const previous = data.months?.[previousMonthOf(monthKey)]?.totals ?? null;

  const change = (now, before) => {
    if (!before) return '';
    const pct = Math.round(((now - before) / before) * 100);
    return pct === 0 ? ' (sama seperti bulan lalu)' : ` (${pct > 0 ? '+' : ''}${pct}% dari bulan lalu)`;
  };
  const pad = (h) => String(h % 24).padStart(2, '0');
  const topChannel = getTopKey(publicChannelCounts(totals.channels, guild));
  const topHour = getTopKey(totals.hours);

  const lines = [
    `💬 **${totals.messages.toLocaleString('id-ID')}** pesan${change(totals.messages, previous?.messages)}`,
    `🎙️ **${formatVoice(totals.voiceMinutes)}** total waktu di voice${change(totals.voiceMinutes, previous?.voiceMinutes)}`,
    `👥 **${ranking.length}** member aktif`,
    `👋 **${totals.joins}** member baru • ${totals.leaves} keluar`,
    topChannel && `🔥 Channel paling ramai: <#${topChannel[0]}> (${topChannel[1].toLocaleString('id-ID')} pesan)`,
    topHour && `⏰ Jam paling ramai: ${pad(Number(topHour[0]))}.00–${pad(Number(topHour[0]) + 1)}.00 WIB`,
  ].filter(Boolean);

  const { writeLine, STYLE } = require('../aiWriter');
  const comment = await writeLine({
    serverName: guild.name,
    task: 'Tulis 1-2 kalimat komentar santai tentang rekap aktivitas server bulan ini. Sebut 1-2 hal paling menarik dari angkanya, '
      + 'bandingkan dengan bulan lalu kalau datanya ada. Jangan mengarang angka.',
    facts: {
      bulan: formatMonthKey(monthKey),
      pesan: totals.messages,
      menit_voice: totals.voiceMinutes,
      member_aktif: ranking.length,
      member_baru: totals.joins,
      keluar: totals.leaves,
      jam_teramai: topHour ? `${pad(Number(topHour[0]))}.00 WIB` : null,
      bulan_lalu: previous ? { pesan: previous.messages, menit_voice: previous.voiceMinutes, member_baru: previous.joins } : null,
    },
    maxChars: 240,
    fallback: () => '',
  });

  const embed = new EmbedBuilder()
    .setColor(0xe67e22)
    .setTitle(`📊 Rekap ${formatMonthKey(monthKey)}`)
    .setDescription([lines.join('\n'), comment && `\n${comment}`].filter(Boolean).join('\n'));

  // What the server talked about this month, from the weekly topic summaries
  const topics = Object.entries(data.weeklyTopics ?? {})
    .filter(([week]) => week.slice(0, 7) === monthKey)
    .map(([, text]) => text);
  if (topics.length) {
    try {
      const summary = await generateText({
        system: `Kamu ChatVM, bot server Discord "${guild.name}".\n${STYLE}\n\nTUGAS: dari ringkasan topik mingguan berikut, tulis 3-4 poin singkat (pakai "- ") tentang apa yang paling ramai dibahas sebulan ini. Jangan sebut info pribadi, jangan mengarang.`,
        content: topics.join('\n\n'),
        maxTokens: 4096,
      });
      if (summary) embed.addFields({ name: '💬 Bulan ini ngobrolin…', value: summary.slice(0, 1024) });
    } catch (error) {
      if (!(error instanceof AIRefusalError)) logApiError('monthly topics', error);
    }
  }
  return embed;
}

function getMonthRanking(guildId, monthKey) {
  return rank(store.get(guildId).months?.[monthKey]?.users);
}

async function announceMonth(client, guildId, monthKey) {
  const data = store.get(guildId);
  const ranking = getMonthRanking(guildId, monthKey);
  const channel = getGuildChannel(client, guildId, 'generalChannelId');
  if (!ranking.length || !channel) {
    console.log(`🗓️ Member of the Month ${monthKey} (${guildId}): nothing to announce`);
    return;
  }

  let winner = null;
  for (const entry of ranking) {
    winner = await channel.guild.members.fetch(entry.id).catch(() => null);
    if (winner) break;
  }
  if (!winner) return;

  const medals = ['🥇', '🥈', '🥉'];
  const leaderboard = ranking.slice(0, LEADERBOARD_SIZE).map((entry, i) => (
    `${medals[i] ?? `**${i + 1}.**`} <@${entry.id}> — **${entry.score}** poin\n`
    + `　💬 ${entry.messages} pesan • 🎙️ ${formatVoice(entry.voiceMinutes)} voice`
  ));

  const embed = new EmbedBuilder()
    .setColor(0xe67e22)
    .setTitle('📊 Klasemen')
    .setDescription(leaderboard.join('\n'))
    .setThumbnail(winner.displayAvatarURL())
    .setFooter({ text: 'Skor sama seperti Member of the Week, dihitung sebulan penuh' });

  const winnerEntry = ranking.find((e) => e.id === winner.id);
  const line = await writeLine({
    serverName: channel.guild.name,
    task: `Tulis ucapan selamat singkat (1-2 kalimat) untuk Member of the Month bulan ${formatMonthKey(monthKey)}. Sebut nama bulannya.`,
    facts: { bulan: formatMonthKey(monthKey), poin: winnerEntry.score, pesan: winnerEntry.messages, menit_voice: winnerEntry.voiceMinutes },
    placeholders: ['{user}'],
    maxChars: 200,
    fallback: () => `Selamat {user}, kamu **Member of the Month** bulan ${formatMonthKey(monthKey)}!`,
  });
  // The new award badge goes inside this post; the win is recorded only once the post is sent
  data.monthHistory ??= [];
  const recorded = data.monthHistory.some((h) => h.month === monthKey);
  const newBadges = badges().previewBadgeLines(winner.user, winner, 'motm', { motmWins: recorded ? 0 : 1 });
  if (newBadges.length) embed.addFields({ name: '🏅 Lencana baru', value: newBadges.join('\n') });
  await channel.send({
    content: `## 🗓️ Member of the Month — ${formatMonthKey(monthKey)}\n${line.replace('{user}', `${winner}`)}`,
    embeds: [embed, await buildMonthRecapEmbed(channel.guild, monthKey, ranking).catch((error) => { console.error('Monthly recap failed:', error.message); return null; })].filter(Boolean),
    allowedMentions: { users: [winner.id] },
  });
  if (!recorded) data.monthHistory.push({ month: monthKey, userId: winner.id, score: winnerEntry.score });
  badges().commitBadges(winner.user, winner, 'motm');
  console.log(`🗓️ Member of the Month ${monthKey} (${guildId}): ${winner.user.tag}`);
}

const RETRY_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8; // ~2 hours of retries, then give up and tell the owner

// A Member of the Month announcement that failed (e.g. Discord hiccup) is tried again later
async function retryPendingMonth(client, guildId, data) {
  const pending = data.pendingMonth;
  if (!pending || Date.now() < pending.nextAt) return;
  // Push the next try forward first, so a slow retry (AI calls) never overlaps the next minute's check
  pending.nextAt = Date.now() + RETRY_MS;
  try {
    await announceMonth(client, guildId, pending.month);
    delete data.pendingMonth;
  } catch (error) {
    pending.attempts += 1;
    pending.nextAt = Date.now() + RETRY_MS;
    if (pending.attempts >= MAX_ATTEMPTS) {
      delete data.pendingMonth;
      require('./maintenance').reportProblem(`motm-${guildId}`, `Pengumuman Member of the Month ${pending.month} gagal terus: \`${error.message}\``);
    }
  }
  markDirty(guildId);
}

// Checks every minute whether a new month started (also catches up after downtime)
let checkingMonth = false;
async function checkNewMonth(client) {
  // One run at a time: a slow post (AI calls) must not overlap the next minute's check
  if (checkingMonth) return;
  checkingMonth = true;
  try {
    await checkNewMonthNow(client);
  } finally {
    checkingMonth = false;
  }
}

async function checkNewMonthNow(client) {
  const currentMonth = getMonthKey();
  for (const guildId of allGuildIds(client)) {
    const data = store.get(guildId);
    await retryPendingMonth(client, guildId, data);
    if (!data.lastCheckedMonth) {
      data.lastCheckedMonth = currentMonth;
      markDirty(guildId);
      continue;
    }
    if (data.lastCheckedMonth === currentMonth) continue;

    const finishedMonth = data.lastCheckedMonth;
    data.lastCheckedMonth = currentMonth;
    // Saved as pending before posting: a restart while the post is being written tries it again later
    data.pendingMonth = { month: finishedMonth, attempts: 1, nextAt: Date.now() + RETRY_MS };
    markDirty(guildId);
    try {
      await announceMonth(client, guildId, finishedMonth);
      delete data.pendingMonth;
    } catch (error) {
      console.error('Error announcing Member of the Month (will retry):', error.message);
    }

    // Keep the last 3 months of monthly stats
    const keep = Object.keys(data.months ?? {}).sort().slice(-3);
    data.months = Object.fromEntries(keep.map((key) => [key, data.months[key]]));
  }
  await saveActivity();
}

function getMotmWins(guildId, userId) {
  return (store.get(guildId).monthHistory ?? []).filter((h) => h.userId === userId).length;
}

const MAX_SONGS_PER_YEAR = 300;
const MAX_SONGS_PER_USER = 50;

// Keep only the most played entries of a { title: count } map
function capCounts(counts, max) {
  const entries = Object.entries(counts);
  if (entries.length <= max) return counts;
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, max));
}

// Memory/file hygiene: old cooldown entries and very long song lists
function prune() {
  const now = Date.now();
  for (const [key, at] of lastCountedMessage) {
    if (now - at > ACTIVITY_MESSAGE_COOLDOWN_MS) lastCountedMessage.delete(key);
  }
  for (const guildId of store.guildIds()) {
    const year = store.get(guildId).years?.[getMonthKey().slice(0, 4)];
    if (!year) continue;
    year.songs = capCounts(year.songs ?? {}, MAX_SONGS_PER_YEAR);
    for (const userId of Object.keys(year.userSongs ?? {})) {
      year.userSongs[userId] = capCounts(year.userSongs[userId], MAX_SONGS_PER_USER);
    }
  }
}

async function startActivityTracking(client) {
  setInterval(prune, 60 * 60 * 1000).unref();
  setInterval(() => trackVoiceMinute(client), TICK_MS);
  setInterval(saveActivity, TICK_MS);
  setInterval(() => checkNewMonth(client).catch(console.error), TICK_MS);
  setInterval(() => announceMissedWeeks(client).catch(console.error), RETRY_MS);
  scheduleNextAnnouncement(client);
  await checkNewMonth(client);
  await announceMissedWeeks(client);
}

module.exports = {
  publicChannelCounts,
  // announceWeek/announceMonth exported for testing
  announceWeek,
  announceMonth,
  trackMessage,
  startActivityTracking,
  saveActivity,
  handleAktivitas,
  handleHallOfFame,
  getMotwStats,
  getAllTimeStats,
  getMotmWins,
  recordMemberChange,
  recordSongPlay,
  getMonthKey,
  getScore,
  // raw data of one server for the monthly report and Wrapped (read-only use)
  getMonthData: (guildId, monthKey) => store.get(guildId).months?.[monthKey] ?? null,
  getYearData: (guildId, year) => store.get(guildId).years?.[year] ?? null,
  getHistory,
  getMonthHistory: (guildId) => [...(store.get(guildId).monthHistory ?? [])],
  getWeeklyTopics: (guildId) => ({ ...(store.get(guildId).weeklyTopics ?? {}) }),
  buildRecapEmbed,
  buildTopicsEmbed,
  buildMonthRecapEmbed,
  getMonthRanking,
  getWeekKey,
  getWeekStart,
  formatWeekPeriod,
  getRanking,
};
