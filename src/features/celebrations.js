// Birthdays (/ultah) and join anniversaries, announced in each server's general channel at 08:00 WIB.
// Birthdays are per server (data/guilds/<id>/celebrations.json; day + month only, no birth year).
const { MessageFlags } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getSetting, getGuildChannel, allGuildIds } = require('../guildSettings');
const { CELEBRATION_HOUR_WIB } = require('../config');
const { writeLine } = require('../aiWriter');
const { getRandomItem, getDisplayName } = require('../utils');
const {
  getWibParts,
  getWibDateKey,
  isValidDate,
  isSameYearlyDate,
  wibToTimestamp,
  discordTime,
} = require('../time');

const DATA_FILE = 'celebrations.json';
const TICK_MS = 60 * 1000;
const MAX_LISTED_ANNIVERSARIES = 20;

const MONTHS = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
const MONTH_CHOICES = MONTHS.map((name, i) => ({ name, value: i + 1 }));

const BIRTHDAY_MESSAGES = [
  '🎂 Selamat ulang tahun {users}! Semoga panjang umur dan sehat selalu 🎉',
  '🎂 Happy birthday {users}! Semoga tahun ini makin seru 🎉',
  '🎉 Hari ini {users} ulang tahun! Selamat ya, semoga semua yang diharapkan tercapai 🎂',
  '🎂 Selamat ulang tahun {users}! Have a great day 🎉',
];

const store = createGuildStore(DATA_FILE, () => ({ birthdays: {}, lastRunDate: null }));
const running = new Set(); // guildIds

function save(guildId) {
  return store.save(guildId).catch((error) => {
    console.error('Error saving celebrations:', error.message);
  });
}

// "@a", "@a dan @b", "@a, @b dan @c"
function joinMentions(ids) {
  const mentions = ids.map((id) => `<@${id}>`);
  return mentions.length > 1
    ? `${mentions.slice(0, -1).join(', ')} dan ${mentions.at(-1)}`
    : mentions[0];
}

function formatBirthday({ day, month }) {
  return `${day} ${MONTHS[month - 1]}`;
}

// ── /ultah ────────────────────────────────────────────────

async function handleSet(interaction) {
  const day = interaction.options.getInteger('tanggal');
  const month = interaction.options.getInteger('bulan');

  if (!isValidDate(2024, month, day)) { // 2024 is a leap year, so Feb 29 is allowed
    await interaction.reply({
      content: `Tanggal ${day} ${MONTHS[month - 1]} tidak ada di kalender 😅`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  store.get(interaction.guildId).birthdays[interaction.user.id] = { day, month };
  await save(interaction.guildId);
  const channelId = getSetting(interaction.guildId, 'generalChannelId');
  await interaction.reply({
    content: `🎂 Oke, ulang tahunmu ${formatBirthday({ day, month })} sudah dicatat.`
      + (channelId ? ` Nanti aku ucapkan di <#${channelId}> jam ${String(CELEBRATION_HOUR_WIB).padStart(2, '0')}.00 WIB!` : ''),
    flags: MessageFlags.Ephemeral,
  });
}

async function handleRemove(interaction) {
  const data = store.get(interaction.guildId);
  const existed = Boolean(data.birthdays[interaction.user.id]);
  delete data.birthdays[interaction.user.id];
  await save(interaction.guildId);
  await interaction.reply({
    content: existed ? '🗑️ Tanggal ulang tahunmu sudah dihapus.' : 'Kamu belum pernah mengisi tanggal ulang tahun.',
    flags: MessageFlags.Ephemeral,
  });
}

async function handleView(interaction) {
  const user = interaction.options.getUser('member') ?? interaction.user;
  const birthday = store.get(interaction.guildId).birthdays[user.id];
  const name = user.id === interaction.user.id
    ? 'Kamu'
    : getDisplayName(interaction.options.getMember('member'), user);

  await interaction.reply({
    content: birthday
      ? `🎂 Ulang tahun ${name === 'Kamu' ? 'kamu' : `**${name}**`}: **${formatBirthday(birthday)}**`
      : `${name === 'Kamu' ? 'Kamu belum' : `**${name}** belum`} mengisi tanggal ulang tahun. Isi pakai \`/ultah set\`.`,
    flags: MessageFlags.Ephemeral,
  });
}

// Next 10 birthdays from today
async function handleList(interaction) {
  const today = getWibParts();
  const todayStart = wibToTimestamp(today.year, today.month, today.day);

  const nextOccurrence = ({ day, month }) => {
    for (const year of [today.year, today.year + 1, today.year + 2, today.year + 3, today.year + 4]) {
      const d = isValidDate(year, month, day) ? day : 28; // Feb 29 -> Feb 28 in non-leap years
      const at = wibToTimestamp(year, month, d);
      if (at >= todayStart) return at;
    }
    return Infinity;
  };

  const upcoming = Object.entries(store.get(interaction.guildId).birthdays)
    .filter(([id]) => interaction.guild.members.cache.has(id))
    .map(([id, birthday]) => ({ id, birthday, at: nextOccurrence(birthday) }))
    .sort((a, b) => a.at - b.at)
    .slice(0, 10);

  await interaction.reply({
    content: upcoming.length
      ? `🎂 **Ulang tahun terdekat:**\n${upcoming.map((u) => `<@${u.id}> — ${formatBirthday(u.birthday)} (${discordTime(u.at, 'R')})`).join('\n')}`
      : 'Belum ada yang mengisi tanggal ulang tahun. Isi punyamu pakai `/ultah set`!',
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

async function handleUltah(interaction) {
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'set') return handleSet(interaction);
  if (subcommand === 'hapus') return handleRemove(interaction);
  if (subcommand === 'lihat') return handleView(interaction);
  if (subcommand === 'daftar') return handleList(interaction);
  return undefined;
}

// ── Daily announcement ────────────────────────────────────

function buildAnniversaryMessage(anniversaries, serverName) {
  if (anniversaries.length === 1) {
    const [{ id, years }] = anniversaries;
    return `🎉 Hari ini tepat **${years} tahun** <@${id}> gabung di ${serverName}! Makasih udah nemenin selama ini.`;
  }

  const listed = anniversaries.slice(0, MAX_LISTED_ANNIVERSARIES);
  const extra = anniversaries.length - listed.length;
  return `🎉 **Anniversary di ${serverName} hari ini:**\n`
    + listed.map(({ id, years }) => `• <@${id}> — ${years} tahun`).join('\n')
    + (extra > 0 ? `\n• dan ${extra} member lainnya` : '')
    + `\nMakasih udah nemenin ${serverName} selama ini!`;
}

async function announceToday(client, guildId) {
  const guild = client.guilds.cache.get(guildId);
  const channel = getGuildChannel(client, guildId, 'generalChannelId');
  if (!guild || !channel) return;
  const data = store.get(guildId);

  const members = await guild.members.fetch();
  const today = getWibParts();

  const birthdayIds = Object.entries(data.birthdays)
    .filter(([id, b]) => members.has(id) && isSameYearlyDate(b.month, b.day, today))
    .map(([id]) => id);

  const anniversaries = [...members.values()]
    .filter((m) => !m.user.bot && m.joinedTimestamp)
    .map((m) => {
      const joined = getWibParts(m.joinedTimestamp);
      return { id: m.id, joined, years: today.year - joined.year };
    })
    .filter(({ joined, years }) => years >= 1 && isSameYearlyDate(joined.month, joined.day, today))
    .sort((a, b) => b.years - a.years);

  if (birthdayIds.length) {
    const line = await writeLine({
      serverName: guild.name,
      task: `Tulis ucapan ulang tahun singkat (1-2 kalimat) untuk ${birthdayIds.length > 1 ? `${birthdayIds.length} member sekaligus` : 'satu member'}.`,
      facts: { jumlah_orang: birthdayIds.length, contoh_gaya: BIRTHDAY_MESSAGES.slice(0, 2) },
      placeholders: ['{users}'],
      maxChars: 180,
      fallback: () => getRandomItem(BIRTHDAY_MESSAGES),
    });
    await channel.send({
      content: `## 🎂 Selamat Ulang Tahun!\n${line.replace('{users}', joinMentions(birthdayIds))}`,
      allowedMentions: { users: birthdayIds },
    });
  }
  if (anniversaries.length) {
    const pinged = anniversaries.slice(0, MAX_LISTED_ANNIVERSARIES).map((a) => a.id);
    let content = buildAnniversaryMessage(anniversaries, guild.name);
    if (anniversaries.length === 1) {
      const [{ id, years }] = anniversaries;
      const line = await writeLine({
        serverName: guild.name,
        task: `Tulis ucapan singkat (1-2 kalimat) karena hari ini tepat ${years} tahun seorang member gabung di server. Sebut angka tahunnya.`,
        facts: { tahun: years, server: guild.name },
        placeholders: ['{user}'],
        maxChars: 180,
        fallback: () => buildAnniversaryMessage([{ id: '{user}', years }], guild.name).replace('<@{user}>', '{user}'),
      });
      content = line.replace('{user}', `<@${id}>`);
    }
    await channel.send({ content: `### 🎊 Anniversary di ${guild.name}\n${content}`, allowedMentions: { users: pinged } });
  }

  console.log(`🎂 Daily celebrations (${guildId}): ${birthdayIds.length} birthday(s), ${anniversaries.length} anniversary(ies)`);
}

// Runs once per day per server, at CELEBRATION_HOUR_WIB or as soon as the bot is online after it
async function checkDaily(client) {
  const todayKey = getWibDateKey();
  if (getWibParts().hour < CELEBRATION_HOUR_WIB) return;
  for (const guildId of allGuildIds(client)) {
    const data = store.get(guildId);
    if (running.has(guildId) || data.lastRunDate === todayKey) continue;
    // Only servers with a general channel get announcements
    if (!getSetting(guildId, 'generalChannelId')) continue;

    running.add(guildId);
    // Loading the member list can time out on Discord's side: try again on the next check (a few times)
    // instead of skipping today's birthdays. Nothing has been posted yet at this point.
    try {
      await client.guilds.cache.get(guildId)?.members.fetch();
    } catch (error) {
      running.delete(guildId);
      data.fetchFails = data.fetchDate === todayKey ? (data.fetchFails ?? 0) + 1 : 1;
      data.fetchDate = todayKey;
      if (data.fetchFails < 4) {
        console.error('Birthday check: member list failed, will retry:', error.message);
        continue;
      }
    }
    data.lastRunDate = todayKey;
    await save(guildId);
    try {
      await announceToday(client, guildId);
    } catch (error) {
      console.error('Error announcing birthdays/anniversaries:', error);
    } finally {
      running.delete(guildId);
    }
  }
}

function startCelebrations(client) {
  // Very first start after today's announcement hour: begin tomorrow instead of posting right away
  if (getWibParts().hour >= CELEBRATION_HOUR_WIB) {
    for (const guildId of allGuildIds(client)) {
      const data = store.get(guildId);
      if (data.lastRunDate) continue;
      data.lastRunDate = getWibDateKey();
      save(guildId);
    }
  }
  setInterval(() => checkDaily(client).catch(console.error), TICK_MS);
  checkDaily(client).catch(console.error);
}

// For /profil: "5 Desember" or null
function getBirthdayText(guildId, userId) {
  const birthday = store.get(guildId).birthdays[userId];
  return birthday ? formatBirthday(birthday) : null;
}

module.exports = { MONTH_CHOICES, getBirthdayText, handleUltah, startCelebrations, buildAnniversaryMessage, joinMentions };
