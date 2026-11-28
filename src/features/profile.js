// /profil: a member card built from data the bot already keeps
const { EmbedBuilder, MessageFlags } = require('discord.js');
const { YOIGAN_GUILD_ID } = require('../config');
const { getDisplayName } = require('../utils');
const { getWibParts, discordTime } = require('../time');
const { getMotwStats } = require('./activity');
const { getBirthdayText } = require('./celebrations');
const { getMinigameStats } = require('./games');
const { getBadgeSummary, checkAchievements } = require('./achievements');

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
  const badges = getBadgeSummary(user.id);
  const motw = getMotwStats(user.id);
  const games = getMinigameStats(user.id);
  const birthday = getBirthdayText(user.id);

  const weekLine = motw.weekRank
    ? `#${motw.weekRank} dari ${motw.weekRankedCount} • ${motw.weekScore} poin`
    : 'Belum masuk peringkat';

  const embed = new EmbedBuilder()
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
      { name: '🎭 Role tertinggi', value: member.roles.highest.id === interaction.guildId ? '-' : `${member.roles.highest}`, inline: true },
      {
        name: '📊 Aktivitas minggu ini',
        value: `${weekLine}\n💬 ${motw.weekMessages} pesan • 🎙️ ${motw.weekVoice} voice`,
        inline: true,
      },
      {
        name: '🏆 Member of the Week',
        value: motw.wins ? `${motw.wins}x menang` : 'Belum pernah',
        inline: true,
      },
      {
        name: '🎮 Minigame',
        value: `${games.monthPoints} poin bulan ini • ${games.allTimePoints} total`
          + (games.championships ? `\n👑 ${games.championships}x juara bulanan` : ''),
        inline: true,
      },
      { name: '🏅 Lencana', value: badges || 'Belum ada. Cek progresnya di `/lencana`.' },
    );

  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

module.exports = { handleProfil, formatMembership };
