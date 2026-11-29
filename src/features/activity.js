// Member of the Week: tracks chat + voice activity in YoiGan! and announces the most
// active member in #general every Monday 00:00 WIB (the moment Sunday turns into Monday).
// Stats are saved to data/activity.json so a restart doesn't lose the week.
const { EmbedBuilder, MessageFlags } = require('discord.js');
const { loadJson, saveJson } = require('../storage');
const { getDisplayName, getAuthorName, describeMessage, getRandomItem } = require('../utils');
const { getWibParts, getWibDateKey, formatMonthKey, discordTime } = require('../time');
const { generateText, logApiError, AIRefusalError } = require('../ai');
const {
  YOIGAN_GUILD_ID,
  WELCOME_CHANNEL_ID,
  MOTW_ROLE_ID,
  ACTIVITY_MESSAGE_COOLDOWN_MS,
  VOICE_MINUTES_PER_POINT,
  ACTIVITY_EXCLUDED_CHANNEL_IDS,
  WELCOME_BACK_AFTER_MS,
} = require('../config');

// Loaded lazily to avoid a circular require (achievements reads stats from this module)
const checkAchievements = (...args) => require('./achievements').checkAchievements(...args);

const WELCOME_BACK_MESSAGES = [
  'Eh {user}, lama nggak kelihatan! Welcome back 👋',
  'Welcome back {user}! Apa kabar nih?',
  '{user} akhirnya muncul lagi 😄 Welcome back!',
  'Wah {user} balik lagi! Kangen nih 👋',
  'Welcome back, {user}! Banyak yang kelewat nih kayaknya 😄',
];

const DATA_FILE = 'activity.json';
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000; // Asia/Jakarta, UTC+7 (no daylight saving)
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const TICK_MS = 60 * 1000;
const WEEKS_TO_KEEP = 5;
const LEADERBOARD_SIZE = 5;

let data = loadJson(DATA_FILE, { weeks: {}, lastAnnouncedWeek: null });
let dirty = false;
let announcing = false;
const lastCountedMessage = new Map(); // userId -> timestamp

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

// ── Stats ─────────────────────────────────────────────────

// A week's data: per-user stats + server-wide totals for the weekly recap
function getWeek(weekKey) {
  data.weeks[weekKey] ??= { users: {} };
  data.weeks[weekKey].totals ??= { messages: 0, voiceMinutes: 0, channels: {}, hours: {} };
  return data.weeks[weekKey];
}

function getUserStats(weekKey, user, member) {
  const { users } = getWeek(weekKey);
  users[user.id] ??= { name: '', messages: 0, voiceMinutes: 0 };
  users[user.id].name = getDisplayName(member, user);
  return users[user.id];
}

// "2026-11" in WIB
function getMonthKey(timestamp = Date.now()) {
  return getWibDateKey(timestamp).slice(0, 7);
}

// Long-term stats next to the weekly ones: per month (Member of the Month) and all-time (achievements)
function getLongTermStats(user, member) {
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

function getMonthTotals(monthKey = getMonthKey()) {
  data.months ??= {};
  data.months[monthKey] ??= { users: {} };
  data.months[monthKey].totals ??= emptyTotals();
  return data.months[monthKey].totals;
}

function getYear(year = getMonthKey().slice(0, 4)) {
  data.years ??= {};
  data.years[year] ??= { users: {}, totals: emptyTotals(), songs: {}, userSongs: {} };
  return data.years[year];
}

// Per-user yearly stats, with a per-month breakdown to find someone's most active month
function getYearUser(user, member) {
  const year = getYear();
  const entry = year.users[user.id] ??= { name: '', messages: 0, voiceMinutes: 0, months: {} };
  entry.name = getDisplayName(member, user);
  const month = getMonthKey().slice(5);
  entry.months[month] ??= { messages: 0, voiceMinutes: 0 };
  return entry;
}

function addMessage(user, member, weekKey) {
  getUserStats(weekKey, user, member).messages += 1;
  for (const stats of getLongTermStats(user, member)) stats.messages += 1;
  const yearUser = getYearUser(user, member);
  yearUser.messages += 1;
  yearUser.months[getMonthKey().slice(5)].messages += 1;
}

function addVoiceMinute(user, member, weekKey) {
  getUserStats(weekKey, user, member).voiceMinutes += 1;
  for (const stats of getLongTermStats(user, member)) stats.voiceMinutes += 1;
  const yearUser = getYearUser(user, member);
  yearUser.voiceMinutes += 1;
  yearUser.months[getMonthKey().slice(5)].voiceMinutes += 1;
  getMonthTotals().voiceMinutes += 1;
  getYear().totals.voiceMinutes += 1;
}

// Joins and leaves (from welcome.js) for the monthly report and Wrapped
function recordMemberChange(type) {
  const key = type === 'join' ? 'joins' : 'leaves';
  getMonthTotals()[key] += 1;
  getYear().totals[key] += 1;
  dirty = true;
}

// Songs requested with /musik (for Wrapped)
function recordSongPlay(user, title) {
  const year = getYear();
  year.songs[title] = (year.songs[title] ?? 0) + 1;
  year.userSongs[user.id] ??= {};
  year.userSongs[user.id][title] = (year.userSongs[user.id][title] ?? 0) + 1;
  dirty = true;
}

function getAllTimeStats(userId) {
  return data.allTime?.[userId] ?? { messages: 0, voiceMinutes: 0 };
}

// Greets someone who chats again after a long time away (replies to their message)
function maybeWelcomeBack(message, now) {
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

function getRanking(weekKey) {
  const users = data.weeks[weekKey]?.users ?? {};
  return Object.entries(users)
    .map(([id, stats]) => ({ id, ...stats, score: getScore(stats) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.messages - a.messages);
}

function formatVoice(minutes) {
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}j ${minutes % 60}m` : `${minutes}m`;
}

// Counts a chat message: every message for the server recap, but for a member's score
// at most once per minute per user (to keep spam from winning)
function trackMessage(message) {
  if (message.guildId !== YOIGAN_GUILD_ID) return;

  const now = Date.now();
  const weekKey = getWeekKey(now);
  const { totals } = getWeek(weekKey);
  const hour = getWibParts(now).hour;
  for (const t of [totals, getMonthTotals(), getYear().totals]) {
    t.messages += 1;
    t.channels[message.channelId] = (t.channels[message.channelId] ?? 0) + 1;
    t.hours[hour] = (t.hours[hour] ?? 0) + 1;
  }
  dirty = true;

  maybeWelcomeBack(message, now);

  if (ACTIVITY_EXCLUDED_CHANNEL_IDS.includes(message.channelId)) return;
  if (now - (lastCountedMessage.get(message.author.id) ?? 0) < ACTIVITY_MESSAGE_COOLDOWN_MS) return;
  lastCountedMessage.set(message.author.id, now);

  addMessage(message.author, message.member, weekKey);
  checkAchievements(message.client, message.author, message.member);
}

// Every minute: +1 voice minute for each person in voice who is actually hanging out
// (at least 2 people in the channel, not deafened, not in the AFK channel)
function trackVoiceMinute(client) {
  const guild = client.guilds.cache.get(YOIGAN_GUILD_ID);
  if (!guild) return;
  const weekKey = getWeekKey();

  for (const channel of guild.channels.cache.values()) {
    if (!channel.isVoiceBased() || channel.id === guild.afkChannelId) continue;

    const humans = channel.members.filter((m) => !m.user.bot);
    if (humans.size < 2) continue;

    for (const member of humans.values()) {
      if (member.voice.selfDeaf || member.voice.serverDeaf) continue;
      addVoiceMinute(member.user, member, weekKey);
      getWeek(weekKey).totals.voiceMinutes += 1; // month/year totals are added in addVoiceMinute
      dirty = true;
      checkAchievements(client, member.user, member);
    }
  }
}

async function saveActivity() {
  if (!dirty) return;
  dirty = false;
  try {
    await saveJson(DATA_FILE, data);
  } catch (error) {
    dirty = true;
    console.error('Error saving activity data:', error.message);
  }
}

// ── Weekly recap ──────────────────────────────────────────

function getTopKey(counts) {
  const entries = Object.entries(counts ?? {});
  if (!entries.length) return null;
  return entries.sort((a, b) => b[1] - a[1])[0];
}

function buildRecapEmbed(weekKey, ranking) {
  const totals = getWeek(weekKey).totals;
  const lines = [
    `💬 **${totals.messages.toLocaleString('id-ID')}** pesan`,
    `🎙️ **${formatVoice(totals.voiceMinutes)}** total waktu di voice`,
    `👥 **${ranking.length}** member aktif`,
  ];

  const topChannel = getTopKey(totals.channels);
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

// ── "Minggu ini YoiGan ngobrolin apa?" ────────────────────

const TOPICS_MAX_PAGES = 15; // up to 1500 messages from #general
const TOPICS_MIN_MESSAGES = 20;
const TOPICS_SYSTEM_PROMPT = `Kamu merangkum topik obrolan seminggu di channel #general server komunitas Discord YoiGan!.
- Tulis 3-5 poin singkat (pakai "- ") tentang topik yang paling ramai dibahas, dalam Bahasa Indonesia yang santai.
- Fokus ke topiknya. Jangan sebut detail pribadi atau info sensitif tentang member, dan jangan pakai mention.
- Rangkum hanya yang benar-benar ada di obrolan, jangan mengarang.
- Maksimal sekitar 600 karakter, tanpa judul.`;

// AI summary of what #general talked about during the week (null if too quiet or on error)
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
      system: TOPICS_SYSTEM_PROMPT,
      content: `Obrolan #general minggu ini (${lines.length} pesan):\n\n<chat>\n${lines.reverse().join('\n')}\n</chat>`,
      maxTokens: 1024,
    });
    if (!topics) return null;

    return new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle('💬 Minggu ini YoiGan ngobrolin…')
      .setDescription(topics);
  } catch (error) {
    if (!(error instanceof AIRefusalError)) logApiError('weekly topics', error);
    return null;
  }
}

// ── /aktivitas ────────────────────────────────────────────

async function handleAktivitas(interaction) {
  if (interaction.guildId !== YOIGAN_GUILD_ID) {
    await interaction.reply({
      content: 'Member of the Week cuma ada di server YoiGan!.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const targetUser = interaction.options.getUser('member') ?? interaction.user;
  const targetMember = interaction.options.getMember('member') ?? interaction.member;
  const weekKey = getWeekKey();
  const ranking = getRanking(weekKey);
  const position = ranking.findIndex((entry) => entry.id === targetUser.id);
  const stats = data.weeks[weekKey]?.users[targetUser.id] ?? { messages: 0, voiceMinutes: 0 };
  const name = getDisplayName(targetMember, targetUser);

  const medals = ['🥇', '🥈', '🥉'];
  const standings = ranking.slice(0, LEADERBOARD_SIZE).map((entry, i) => (
    `${medals[i] ?? `**${i + 1}.**`} <@${entry.id}> — **${entry.score}** poin`
  ));

  const nextAnnouncement = getWeekStart() + WEEK_MS;
  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle(`📊 Aktivitas ${name} minggu ini`)
    .setThumbnail(targetUser.displayAvatarURL())
    .setDescription(
      `**Peringkat:** ${position >= 0 ? `#${position + 1} dari ${ranking.length}` : 'belum masuk peringkat'}\n`
      + `**Skor:** ${getScore(stats)} poin\n`
      + `💬 ${stats.messages} pesan • 🎙️ ${formatVoice(stats.voiceMinutes)} voice\n\n`
      + `**Klasemen sementara**\n${standings.join('\n') || 'Belum ada yang aktif minggu ini.'}\n\n`
      + `Member of the Week diumumkan ${discordTime(nextAnnouncement, 'R')}.`,
    )
    .setFooter({
      text: `Skor: 1 poin per pesan (maks 1 per menit) + 1 poin per ${VOICE_MINUTES_PER_POINT} menit di voice`,
    });

  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

// ── Hall of Fame ──────────────────────────────────────────

// For /profil: how often a member won, and their activity this week
// Member of the Week winners, oldest first
function getHistory() {
  return [...(data.history ?? [])].sort((a, b) => a.week.localeCompare(b.week));
}

function getMotwStats(userId) {
  const wins = getHistory().filter((h) => h.userId === userId);
  const weekKey = getWeekKey();
  const ranking = getRanking(weekKey);
  const stats = data.weeks[weekKey]?.users[userId] ?? { messages: 0, voiceMinutes: 0 };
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
  const history = getHistory();

  if (!history.length) {
    await interaction.reply(
      `🏆 Belum ada Member of the Week. Pemenang pertama diumumkan ${discordTime(getWeekStart() + WEEK_MS, 'R')} di <#${WELCOME_CHANNEL_ID}>!`,
    );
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

// Gives the role to the winner and takes it from last week's holder
async function updateMotwRole(guild, winner) {
  const role = guild.roles.cache.get(MOTW_ROLE_ID);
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

async function announceWeek(client, weekKey) {
  if (announcing || (data.lastAnnouncedWeek && data.lastAnnouncedWeek >= weekKey)) return;
  announcing = true;

  try {
    const ranking = getRanking(weekKey);
    const channel = await client.channels.fetch(WELCOME_CHANNEL_ID).catch(() => null);

    if (!ranking.length || !channel) {
      console.log(`🏆 Member of the Week ${weekKey}: nothing to announce`);
    } else {
      const guild = channel.guild;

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
          .setTitle('🏆 Member of the Week')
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
        await channel.send({
          content: `🏆 Selamat ${winner}, kamu **Member of the Week** minggu ini!`,
          embeds: [embed, buildRecapEmbed(weekKey, ranking), topicsEmbed].filter(Boolean),
          allowedMentions: { users: [winner.id] },
        });
        console.log(`🏆 Member of the Week ${weekKey}: ${winner.user.tag}`);

        // Hall of Fame history
        const entry = ranking.find((e) => e.id === winner.id);
        data.history ??= [];
        data.history.push({
          week: weekKey,
          userId: winner.id,
          name: getDisplayName(winner, winner.user),
          score: entry.score,
          messages: entry.messages,
          voiceMinutes: entry.voiceMinutes,
        });
        checkAchievements(client, winner.user, winner);
      }
    }

    data.lastAnnouncedWeek = weekKey;
    const keep = Object.keys(data.weeks).sort().slice(-WEEKS_TO_KEEP);
    data.weeks = Object.fromEntries(keep.map((key) => [key, data.weeks[key]]));
    dirty = true;
    await saveActivity();
  } catch (error) {
    console.error('Error announcing Member of the Week:', error);
  } finally {
    announcing = false;
  }
}

function scheduleNextAnnouncement(client) {
  const nextMonday = getWeekStart() + WEEK_MS;
  const delay = nextMonday - Date.now() + 5000; // a few seconds after midnight

  setTimeout(async () => {
    await announceWeek(client, getWeekKey(nextMonday - 1)); // the week that just ended
    scheduleNextAnnouncement(client);
  }, delay);

  console.log(`📅 Member of the Week announcement in ${Math.round(delay / 3600000)} hours`);
}

// If the bot was offline at Monday 00:00, announce the missed week on startup
async function announceMissedWeek(client) {
  const currentWeek = getWeekKey();
  const missed = Object.keys(data.weeks)
    .filter((key) => key < currentWeek && (!data.lastAnnouncedWeek || key > data.lastAnnouncedWeek))
    .sort()
    .pop();
  if (missed) await announceWeek(client, missed);
}

// ── Member of the Month (announced on the 1st, 00:00 WIB) ──

function getMonthRanking(monthKey) {
  const users = data.months?.[monthKey]?.users ?? {};
  return Object.entries(users)
    .map(([id, stats]) => ({ id, ...stats, score: getScore(stats) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.messages - a.messages);
}

async function announceMonth(client, monthKey) {
  const ranking = getMonthRanking(monthKey);
  const channel = await client.channels.fetch(WELCOME_CHANNEL_ID).catch(() => null);
  if (!ranking.length || !channel) {
    console.log(`🗓️ Member of the Month ${monthKey}: nothing to announce`);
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
    .setTitle(`🗓️ Member of the Month — ${formatMonthKey(monthKey)}`)
    .setDescription(leaderboard.join('\n'))
    .setThumbnail(winner.displayAvatarURL())
    .setFooter({ text: 'Skor sama seperti Member of the Week, dihitung sebulan penuh' });

  await channel.send({
    content: `🗓️ Selamat ${winner}, kamu **Member of the Month** bulan ${formatMonthKey(monthKey)}!`,
    embeds: [embed],
    allowedMentions: { users: [winner.id] },
  });

  const entry = ranking.find((e) => e.id === winner.id);
  data.monthHistory ??= [];
  data.monthHistory.push({ month: monthKey, userId: winner.id, score: entry.score });
  console.log(`🗓️ Member of the Month ${monthKey}: ${winner.user.tag}`);
}

// Checks every minute whether a new month started (also catches up after downtime)
async function checkNewMonth(client) {
  const currentMonth = getMonthKey();
  if (!data.lastCheckedMonth) {
    data.lastCheckedMonth = currentMonth;
    dirty = true;
    return;
  }
  if (data.lastCheckedMonth === currentMonth) return;

  const finishedMonth = data.lastCheckedMonth;
  data.lastCheckedMonth = currentMonth;
  dirty = true;
  try {
    await announceMonth(client, finishedMonth);
  } catch (error) {
    console.error('Error announcing Member of the Month:', error);
  }

  // Keep the last 3 months of monthly stats
  const keep = Object.keys(data.months ?? {}).sort().slice(-3);
  data.months = Object.fromEntries(keep.map((key) => [key, data.months[key]]));
  await saveActivity();
}

function getMotmWins(userId) {
  return (data.monthHistory ?? []).filter((h) => h.userId === userId).length;
}

async function startActivityTracking(client) {
  setInterval(() => trackVoiceMinute(client), TICK_MS);
  setInterval(saveActivity, TICK_MS);
  setInterval(() => checkNewMonth(client), TICK_MS);
  scheduleNextAnnouncement(client);
  await checkNewMonth(client);
  await announceMissedWeek(client);
}

module.exports = {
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
  // raw data for the monthly report and Wrapped (read-only use)
  getMonthData: (monthKey) => data.months?.[monthKey] ?? null,
  getYearData: (year) => data.years?.[year] ?? null,
  getHistory,
  getMonthHistory: () => [...(data.monthHistory ?? [])],
  getWeeklyTopics: () => ({ ...(data.weeklyTopics ?? {}) }),
  buildRecapEmbed,
  buildTopicsEmbed,
  getMonthRanking,
  // exported for testing
  getWeekKey,
  getWeekStart,
  formatWeekPeriod,
  getRanking,
};
