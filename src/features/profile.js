// /profil: a member card (PNG image) built from data the bot already keeps.
// Falls back to an embed if the image can't be drawn.
const { AttachmentBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const { getDisplayName } = require('../utils');
const { getWibParts, discordTime } = require('../time');
const { getMotwStats, getAllTimeStats, getRanking, getWeekKey } = require('./activity');
const { getBirthdayText } = require('./celebrations');
const { getMinigameStats } = require('./games');
const { getBadgeSummary, getEarnedBadges, checkAchievements } = require('./achievements');
const { getStreakStats } = require('./streaks');

// "3 tahun 2 bulan", "5 bulan", "kurang dari sebulan"
function formatMembership(joinedTimestamp) {
  const joined = getWibParts(joinedTimestamp);
  const now = getWibParts();
  let months = (now.year - joined.year) * 12 + (now.month - joined.month);
  if (now.day < joined.day) months -= 1;
  if (months < 1) return 'kurang dari sebulan';

  const years = Math.floor(months / 12);
  const rest = months % 12;
  return [years && `${years} tahun`, rest && `${rest} bulan`].filter(Boolean).join(' ');
}

const formatNumber = (n) => n.toLocaleString('id-ID');

function formatJoinDate(timestamp) {
  return new Date(timestamp).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' });
}

async function buildCardImage(user, member, guildId) {
  // Loaded lazily so a missing canvas binary only disables the image, not the whole bot
  const { renderProfileCard } = require('./profileCard');
  const allTime = getAllTimeStats(guildId, user.id);
  const motw = getMotwStats(guildId, user.id);
  const games = getMinigameStats(guildId, user.id);
  const streaks = getStreakStats(guildId, user.id);
  const topScore = getRanking(guildId, getWeekKey())[0]?.score ?? 0;
  const birthday = getBirthdayText(guildId, user.id);

  const joinedText = member.joinedTimestamp
    ? `Gabung ${formatJoinDate(member.joinedTimestamp)} • ${formatMembership(member.joinedTimestamp)}`
    : 'Tanggal gabung tidak diketahui';
  const joined = member.premiumSince ? `${joinedText} • Server Booster` : joinedText;

  const png = await renderProfileCard({
    name: getDisplayName(member, user),
    subtitle: birthday ? `${joined} • Ultah ${birthday}` : joined,
    roleName: member.roles.highest.id === guildId ? null : member.roles.highest.name,
    avatarUrl: member.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }),
    accent: member.displayColor ? `#${member.displayColor.toString(16).padStart(6, '0')}` : null,
    stats: [
      { label: 'pesan', value: formatNumber(allTime.messages) },
      { label: 'jam voice', value: formatNumber(Math.floor(allTime.voiceMinutes / 60)) },
      { label: 'streak harian', value: `${streaks.dailyCurrent} hari` },
      { label: 'poin minigame', value: formatNumber(games.allTimePoints) },
      { label: 'menang MOTW', value: `${motw.wins}x` },
    ],
    progress: {
      label: motw.weekRank
        ? `Minggu ini: peringkat #${motw.weekRank} dari ${motw.weekRankedCount} • ${motw.weekScore} poin`
        : 'Minggu ini: belum masuk peringkat',
      ratio: topScore ? motw.weekScore / topScore : 0,
    },
    serverName: member.guild.name,
    badges: getEarnedBadges(guildId, user.id).map(({ achievement, tier }) => ({ name: achievement.name, tier })),
  });
  return new AttachmentBuilder(png, { name: 'profil.png' });
}

// The previous text-only card, used if drawing the image fails
function buildCardEmbed(user, member, guildId) {
  const badges = getBadgeSummary(guildId, user.id);
  const motw = getMotwStats(guildId, user.id);
  const games = getMinigameStats(guildId, user.id);
  const birthday = getBirthdayText(guildId, user.id);
  const streaks = getStreakStats(guildId, user.id);

  const weekLine = motw.weekRank
    ? `#${motw.weekRank} dari ${motw.weekRankedCount} • ${motw.weekScore} poin`
    : 'Belum masuk peringkat';

  return new EmbedBuilder()
    .setColor(member.displayColor || 0x5865f2)
    .setAuthor({ name: getDisplayName(member, user), iconURL: user.displayAvatarURL() })
    .setThumbnail(member.displayAvatarURL({ size: 256 }))
    .addFields(
      {
        name: '📅 Gabung server',
        value: member.joinedTimestamp
          ? `${discordTime(member.joinedTimestamp, 'D')}\n${formatMembership(member.joinedTimestamp)}`
          : 'Tidak diketahui',
        inline: true,
      },
      { name: '🎂 Ulang tahun', value: birthday ?? 'Belum diisi (`/ultah set`)', inline: true },
      { name: '🎭 Role tertinggi', value: member.roles.highest.id === guildId ? '-' : `${member.roles.highest}`, inline: true },
      {
        name: '📊 Aktivitas minggu ini',
        value: `${weekLine}\n💬 ${motw.weekMessages} pesan • 🎙️ ${motw.weekVoice} voice`,
        inline: true,
      },
      { name: '🏆 Member of the Week', value: motw.wins ? `${motw.wins}x menang` : 'Belum pernah', inline: true },
      {
        name: '🎮 Minigame',
        value: `${games.monthPoints} poin bulan ini • ${games.allTimePoints} total`
          + (games.championships ? `\n👑 ${games.championships}x juara bulanan` : ''),
        inline: true,
      },
      { name: '🔥 Streak', value: `${streaks.dailyCurrent} hari • ${streaks.weeklyCurrent} minggu`, inline: true },
      { name: '🏅 Lencana', value: badges || 'Belum ada. Cek progresnya di `/lencana`.' },
    )
    .addFields(boosterField(member, guildId) ?? []);
}

// "💜 Server Booster" while boosting: since when, and how many boosts the bot has seen
function boosterField(member, guildId) {
  if (!member.premiumSince) return null;
  const seen = require('./boosts').boostInfo(guildId, member.id);
  return {
    name: '💜 Server Booster',
    value: `Sejak ${discordTime(member.premiumSinceTimestamp, 'D')}${seen?.count > 1 ? ` • ${seen.count}x boost` : ''}`,
    inline: true,
  };
}

async function handleProfil(interaction) {
  const user = interaction.options.getUser('member') ?? interaction.user;
  const member = interaction.options.getMember('member') ?? (user.id === interaction.user.id ? interaction.member : null);
  if (!member) {
    await interaction.reply({ content: 'Member itu tidak ada di server ini.', flags: MessageFlags.Ephemeral });
    return;
  }

  checkAchievements(interaction.client, user, member);
  await interaction.deferReply();

  // The AI nickname is written while the card is drawn
  const nicknamePromise = writeNickname(user, member, interaction.guildId);
  try {
    const file = await buildCardImage(user, member, interaction.guildId);
    await interaction.editReply({ content: await nicknamePromise, files: [file], allowedMentions: { parse: [] } });
  } catch (error) {
    console.error('Error drawing profile card:', error.message);
    await interaction.editReply({ content: await nicknamePromise, embeds: [buildCardEmbed(user, member, interaction.guildId)], allowedMentions: { parse: [] } });
  }
}

// "✨ Penunggu Voice Malam — ..." from the member's stats in this server (empty if the AI fails)
async function writeNickname(user, member, guildId) {
  const allTime = getAllTimeStats(guildId, user.id);
  const motw = getMotwStats(guildId, user.id);
  const games = getMinigameStats(guildId, user.id);
  const streaks = getStreakStats(guildId, user.id);
  const line = await require('../aiWriter').writeLine({
    serverName: member.guild.name,
    task: 'Kasih julukan lucu 2-4 kata untuk member ini berdasarkan datanya, lalu tanda " — " dan 1 kalimat pendek kenapa. '
      + 'Contoh gaya: Penunggu Voice Malam — hampir tiap malam nongkrong di voice. Jangan menghina. Kalau datanya masih sedikit, bikin julukan ringan aja.',
    facts: {
      lama_di_server: member.joinedTimestamp ? formatMembership(member.joinedTimestamp) : null,
      total_pesan: allTime.messages,
      jam_voice: Math.floor(allTime.voiceMinutes / 60),
      member_of_the_week_menang: motw.wins,
      poin_minigame: games.allTimePoints,
      streak_harian: streaks.dailyCurrent,
      lencana: getEarnedBadges(guildId, user.id).map(({ achievement }) => achievement.name),
    },
    maxChars: 140,
    fallback: () => '',
  });
  return line ? `✨ ${line}` : undefined;
}

module.exports = { handleProfil, formatMembership };
