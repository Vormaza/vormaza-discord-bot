// /lagimain: who is playing what right now (from Discord's "Playing ..." status).
// Needs the Presence Intent; without it the command explains that it's off.
const { ActivityType, GatewayIntentBits, MessageFlags, EmbedBuilder } = require('discord.js');
const { discordTime } = require('../time');

const MAX_PLAYERS_LISTED = 25;
const MAX_GAMES_LISTED = 10;

// { gameName: [{ userId, since }] } for everyone currently playing something
function collectPlayers(guild) {
  const games = new Map();
  for (const presence of guild.presences.cache.values()) {
    if (presence.status === 'offline' || presence.user?.bot || presence.member?.user.bot) continue;
    for (const activity of presence.activities) {
      if (activity.type !== ActivityType.Playing) continue;
      if (!games.has(activity.name)) games.set(activity.name, []);
      games.get(activity.name).push({ userId: presence.userId, since: activity.timestamps?.start?.getTime() ?? null });
    }
  }
  return games;
}

async function handleLagiMain(interaction) {
  if (!interaction.client.options.intents.has(GatewayIntentBits.GuildPresences)) {
    await interaction.reply({
      content: 'Fitur ini belum aktif: nyalakan **Presence Intent** di Discord Developer Portal → Bot, lalu restart bot.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const query = interaction.options.getString('game')?.trim().toLowerCase();
  const games = collectPlayers(interaction.guild);
  const embed = new EmbedBuilder().setColor(0x57f287);

  if (query) {
    const matches = [...games.entries()].filter(([name]) => name.toLowerCase().includes(query));
    const players = matches.flatMap(([name, list]) => list.map((p) => ({ ...p, game: name })));

    if (!players.length) {
      await interaction.reply({ content: `Lagi tidak ada yang main **${query}** sekarang. Coba ajak pakai mention role atau di voice 🎮`, allowedMentions: { parse: [] } });
      return;
    }

    const showGameName = matches.length > 1;
    const lines = players.slice(0, MAX_PLAYERS_LISTED).map((p) => (
      `• <@${p.userId}>${showGameName ? ` — ${p.game}` : ''}${p.since ? ` (sejak ${discordTime(p.since, 'R')})` : ''}`
    ));
    if (players.length > MAX_PLAYERS_LISTED) lines.push(`• dan ${players.length - MAX_PLAYERS_LISTED} lainnya`);

    embed
      .setTitle(`🎮 Lagi main ${showGameName ? `"${query}"` : matches[0][0]}: ${players.length} orang`)
      .setDescription(lines.join('\n'));
  } else {
    const top = [...games.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, MAX_GAMES_LISTED);

    if (!top.length) {
      await interaction.reply('Lagi tidak ada yang main game sekarang 😴');
      return;
    }

    embed
      .setTitle('🎮 Lagi pada main apa?')
      .setDescription(top.map(([name, list]) => {
        const names = list.slice(0, 3).map((p) => `<@${p.userId}>`).join(', ');
        const more = list.length > 3 ? ` +${list.length - 3}` : '';
        return `**${name}** — ${list.length} orang\n　${names}${more}`;
      }).join('\n'))
      .setFooter({ text: 'Pakai /lagimain game:<nama> untuk lihat semua pemain satu game' });
  }

  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

module.exports = { handleLagiMain, collectPlayers };
