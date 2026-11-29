// /profil: a member card (PNG image) built from data the bot already keeps.
// Falls back to an embed if the image can't be drawn.
const { AttachmentBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const { YOIGAN_GUILD_ID } = require('../config');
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
  const allTime = getAllTimeStats(user.id);
  const motw = getMotwStats(user.id);
  const games = getMinigameStats(user.id);
  const streaks = getStreakStats(user.id);
  const topScore = getRanking(getWeekKey())[0]?.score ?? 0;
  const birthday = getBirthdayText(user.id);

  const joined = member.joinedTimestamp
    ? `Gabung ${formatJoinDate(member.joinedTimestamp)} • ${formatMembership(member.joinedTimestamp)}`
    : 'Tanggal gabung tidak diketahui';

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
    badges: getEarnedBadges(user.id).map(({ achievement, tier }) => ({ name: achievement.name, tier })),
  });
  return new AttachmentBuilder(png, { name: 'profil.png' });
}

// The previous text-only card, used if drawing the image fails
function buildCardEmbed(user, member, guildId) {
  const badges = getBadgeSummary(user.id);
  const motw = getMotwStats(user.id);
  const games = getMinigameStats(user.id);
  const birthday = getBirthdayText(user.id);
  const streaks = getStreakStats(user.id);

  const weekLine = motw.weekRank
    ? `#${motw.weekRank} dari ${motw.weekRankedCount} • ${motw.weekScore} poin`
    : 'Belum masuk peringkat';

  return new EmbedBuilder()
    .setColor(member.displayColor || 0x5865f2)
    .setAuthor({ name: getDisplayName(member, user), iconURL: user.displayAvatarURL() })
    .setThumbnail(member.displayAvatarURL({ size: 256 }))
    .addFields(
      {
        name: '📅 Gabung YoiGan',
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
    );
}

async function handleProfil(interaction) {
  if (interaction.guildId !== YOIGAN_GUILD_ID) {
    await interaction.reply({ content: 'Profil cuma ada di server YoiGan!.', flags: MessageFlags.Ephemeral });
    return;
  }

  const user = interaction.options.getUser('member') ?? interaction.user;
  const member = interaction.options.getMember('member') ?? (user.id === interaction.user.id ? interaction.member : null);
  if (!member) {
    await interaction.reply({ content: 'Member itu tidak ada di server ini.', flags: MessageFlags.Ephemeral });
    return;
  }

  checkAchievements(interaction.client, user, member);
  await interaction.deferReply();

  try {
    const file = await buildCardImage(user, member, interaction.guildId);
    await interaction.editReply({ files: [file], allowedMentions: { parse: [] } });
  } catch (error) {
    console.error('Error drawing profile card:', error.message);
    await interaction.editReply({ embeds: [buildCardEmbed(user, member, interaction.guildId)], allowedMentions: { parse: [] } });
  }
}

module.exports = { handleProfil, formatMembership };
