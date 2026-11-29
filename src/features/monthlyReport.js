// Monthly server report for the owner: DMed on the 1st at 09:00 WIB for the month that just
// ended (one report per server, each with only that server's data), and available any time
// (month so far) with /laporan. Includes an AI analysis.
const { ChannelType, EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { createGuildStore } = require('../storage');
const { generateText, logApiError } = require('../ai');
const { OWNER_ID, YOIGAN_GUILD_ID, AI_MONTHLY_BUDGET_USD } = require('../config');
const { allGuildIds } = require('../guildSettings');
const { getWibParts, formatMonthKey } = require('../time');
const activity = require('./activity');
const { getPendingCount } = require('./suggestions');
const { dmOwner } = require('./maintenance');

const STATE_FILE = 'monthly-report.json';
const REPORT_HOUR_WIB = 9;
const TICK_MS = 60 * 1000;

const analysisPrompt = (serverName) => `Kamu analis komunitas untuk pemilik server Discord Indonesia "${serverName}".
Diberi statistik sebulan dalam JSON, tulis dalam Bahasa Indonesia yang santai dan to the point:
- 3 poin pengamatan paling penting (pakai "- "), sebut angka kalau relevan.
- 2 saran konkret yang bisa dilakukan pemilik server bulan depan (pakai "→ ").
Jangan mengarang data yang tidak ada. Maksimal sekitar 900 karakter.`;

const stateStore = createGuildStore(STATE_FILE, () => ({ lastReportMonth: null }));

function formatHours(minutes) {
  return `${Math.round(minutes / 60).toLocaleString('id-ID')} jam`;
}

function previousMonthKey() {
  const { year, month } = getWibParts();
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

// Collects the month's numbers into a plain object (also what the AI analyses)
function collectStats(client, guildId, monthKey) {
  const guild = client.guilds.cache.get(guildId);
  const totals = activity.getMonthData(guildId, monthKey)?.totals ?? {};
  const ranking = activity.getMonthRanking(guildId, monthKey);
  const channelName = (id) => guild?.channels.cache.get(id)?.name ?? 'channel-terhapus';

  const channelCounts = Object.entries(totals.channels ?? {}).sort((a, b) => b[1] - a[1]);
  const everyone = guild?.roles.everyone;
  const quietChannels = guild
    ? [...guild.channels.cache.values()]
      .filter((c) => c.type === ChannelType.GuildText && c.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel))
      .map((c) => ({ name: c.name, messages: totals.channels?.[c.id] ?? 0 }))
      .sort((a, b) => a.messages - b.messages)
      .slice(0, 5)
    : [];
  const busiestHour = Object.entries(totals.hours ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0];

  return {
    month: formatMonthKey(monthKey),
    memberCount: guild?.memberCount ?? null,
    joins: totals.joins ?? 0,
    leaves: totals.leaves ?? 0,
    messages: totals.messages ?? 0,
    voiceMinutes: totals.voiceMinutes ?? 0,
    activeMembers: ranking.length,
    topMembers: ranking.slice(0, 3).map((r) => ({ id: r.id, name: r.name, score: r.score })),
    busiestChannels: channelCounts.slice(0, 3).map(([id, count]) => ({ name: channelName(id), messages: count })),
    quietChannels,
    busiestHour: busiestHour === undefined ? null : Number(busiestHour),
    pendingSuggestions: getPendingCount(guildId),
  };
}

// Claude spend for the month (whole bot), only for the owner (in YoiGan's report)
function aiSpendField(monthKey) {
  const spend = require('../aiLimits').getMonthSpend(monthKey);
  const value = spend
    ? `~USD ${spend.usd.toFixed(2)} dari batas USD ${AI_MONTHLY_BUDGET_USD} (${spend.requests.toLocaleString('id-ID')} permintaan AI)`
    : 'Belum ada data';
  return { name: '🤖 Pemakaian Claude', value };
}

async function buildReport(client, guildId, monthKey, { monthToDate = false, forOwner = true } = {}) {
  const stats = collectStats(client, guildId, monthKey);
  const serverName = client.guilds.cache.get(guildId)?.name ?? 'Server';
  const net = stats.joins - stats.leaves;
  const medals = ['🥇', '🥈', '🥉'];
  const pad = (h) => String(h % 24).padStart(2, '0');

  const embed = new EmbedBuilder()
    .setColor(0x3498db)
    .setTitle(`📊 Laporan ${serverName} — ${stats.month}${monthToDate ? ' (sejauh ini)' : ''}`)
    .addFields(
      {
        name: '👥 Member',
        value: `${stats.memberCount?.toLocaleString('id-ID') ?? '?'} total\n+${stats.joins} masuk • -${stats.leaves} keluar (${net >= 0 ? '+' : ''}${net})`,
        inline: true,
      },
      {
        name: '💬 Aktivitas',
        value: `${stats.messages.toLocaleString('id-ID')} pesan\n${formatHours(stats.voiceMinutes)} voice\n${stats.activeMembers} member aktif`,
        inline: true,
      },
      {
        name: '⏰ Jam teramai',
        value: stats.busiestHour === null ? '-' : `${pad(stats.busiestHour)}.00–${pad(stats.busiestHour + 1)}.00 WIB`,
        inline: true,
      },
      {
        name: '🔥 Channel teramai',
        value: stats.busiestChannels.map((c) => `#${c.name} (${c.messages})`).join('\n') || '-',
        inline: true,
      },
      {
        name: '😴 Channel paling sepi',
        value: stats.quietChannels.map((c) => `#${c.name} (${c.messages})`).join('\n') || '-',
        inline: true,
      },
      {
        name: '🏆 Paling aktif',
        value: stats.topMembers.map((m, i) => `${medals[i]} <@${m.id}> (${m.score} poin)`).join('\n') || '-',
        inline: true,
      },
      { name: '💡 Saran member', value: `${stats.pendingSuggestions} saran menunggu tanggapan (\`/saran tanggapi\`)` },
      ...(guildId === YOIGAN_GUILD_ID && forOwner ? [aiSpendField(monthKey)] : []),
    )
    .setFooter({ text: 'Data server ini saja • hanya kamu yang menerima laporan ini' });

  try {
    const analysis = await generateText({
      system: analysisPrompt(serverName),
      content: JSON.stringify({ ...stats, topMembers: stats.topMembers.map((m) => ({ name: m.name, score: m.score })) }),
      maxTokens: 4096,
    });
    if (analysis) embed.addFields({ name: '🤖 Analisis', value: analysis.slice(0, 1024) });
  } catch (error) {
    logApiError('monthly report', error);
  }

  return embed;
}

async function checkMonthlyReport(client) {
  const now = getWibParts();
  const reportMonth = previousMonthKey();
  // On the 1st (or the next two days, if the bot was offline) after 09:00 WIB
  if (now.day > 3 || (now.day === 1 && now.hour < REPORT_HOUR_WIB)) return;

  for (const guildId of allGuildIds(client)) {
    const state = stateStore.get(guildId);
    if (state.lastReportMonth === reportMonth) continue;
    state.lastReportMonth = reportMonth;
    await stateStore.save(guildId).catch(() => {});
    // Skip servers with no activity that month
    if (!activity.getMonthData(guildId, reportMonth)?.totals?.messages) continue;
    try {
      const embed = await buildReport(client, guildId, reportMonth);
      await dmOwner({ embeds: [embed], allowedMentions: { parse: [] } });
      console.log(`📊 Monthly report sent for ${reportMonth} (${guildId})`);
    } catch (error) {
      console.error('Monthly report failed:', error.message);
    }
  }
}

// /laporan: the current month so far (owner or admins)
async function handleLaporan(interaction) {
  const allowed = interaction.user.id === OWNER_ID || interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
  if (!allowed || !interaction.guildId) {
    await interaction.reply({ content: 'Laporan server cuma untuk admin.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const embed = await buildReport(interaction.client, interaction.guildId, activity.getMonthKey(), {
    monthToDate: true,
    forOwner: interaction.user.id === OWNER_ID, // other admins don't see the bot's AI spend
  });
  await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

function startMonthlyReport(client) {
  setInterval(() => checkMonthlyReport(client).catch(console.error), TICK_MS);
  checkMonthlyReport(client).catch(console.error);
}

module.exports = { startMonthlyReport, handleLaporan, buildReport, collectStats };
