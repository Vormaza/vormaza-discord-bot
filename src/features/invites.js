// Invite tracker: who invited each new member. The bot remembers how many times each invite link was used;
// when someone joins, the link whose count went up is the one they used. /undangan top ranks the members
// who brought in the most people who stayed, /undangan cek shows one member.
// Discord only lets a bot read invite counts with the Manage Server permission; without it nothing is tracked.
const { EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getDisplayName } = require('../utils');

const VANITY = 'vanity';
const TOP_SIZE = 10;

// guildId -> { joins: { memberId: { inviterId, code, at } } }
const store = createGuildStore('invites.json', () => ({ joins: {} }));
const uses = new Map(); // guildId -> Map(code -> { uses, inviterId, maxUses })
const queues = new Map(); // guildId -> promise chain (joins are handled one at a time)
const pending = new Map(); // memberId -> promise of the join's inviter info

function canTrack(guild) {
  return Boolean(guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild));
}

// Current use counts of every invite (and the vanity link) in a server
async function readUses(guild) {
  const map = new Map();
  const invites = await guild.invites.fetch({ cache: false });
  for (const invite of invites.values()) {
    map.set(invite.code, { uses: invite.uses ?? 0, inviterId: invite.inviterId ?? invite.inviter?.id ?? null, maxUses: invite.maxUses ?? 0 });
  }
  if (guild.vanityURLCode) {
    const vanity = await guild.fetchVanityData().catch(() => null);
    if (vanity) map.set(VANITY, { uses: vanity.uses ?? 0, inviterId: null, maxUses: 0 });
  }
  return map;
}

async function refresh(guild) {
  if (!canTrack(guild)) return;
  try {
    uses.set(guild.id, await readUses(guild));
  } catch (error) {
    console.error(`Invite counts unreadable in ${guild.name}:`, error.message);
  }
}

// The invite whose count went up between two readings; a single-use invite that disappeared counts too.
// More than one candidate (two people joined at once) means it can't be told apart: null.
function findUsedInvite(before, after) {
  const grew = [];
  for (const [code, now] of after) {
    const was = before.get(code);
    if (now.uses > (was?.uses ?? 0)) grew.push(code);
  }
  if (grew.length === 1) return grew[0];
  if (grew.length > 1) return null;
  const vanished = [...before.keys()].filter((code) => code !== VANITY && !after.has(code)
    && before.get(code).maxUses && before.get(code).uses + 1 >= before.get(code).maxUses);
  return vanished.length === 1 ? vanished[0] : null;
}

async function resolveJoin(member) {
  const { guild } = member;
  if (!canTrack(guild)) return null;
  const before = uses.get(guild.id);
  let after;
  try {
    after = await readUses(guild);
  } catch (error) {
    console.error('Invite check failed:', error.message);
    return null;
  }
  uses.set(guild.id, after);
  if (!before) return null; // first reading since start: nothing to compare with

  const code = findUsedInvite(before, after);
  const info = after.get(code) ?? before.get(code);
  const record = { inviterId: code === VANITY ? null : info?.inviterId ?? null, code: code ?? null, at: Date.now() };
  const data = store.get(guild.id);
  data.joins[member.id] = record;
  await store.save(guild.id);
  return record;
}

// Called on every join (one at a time per server, so two joins don't read the same counts)
function trackJoin(member) {
  if (member.user?.bot) return Promise.resolve(null);
  const previous = queues.get(member.guild.id) ?? Promise.resolve();
  const job = previous.then(() => resolveJoin(member)).catch((error) => {
    console.error('Invite tracking failed:', error.message);
    return null;
  });
  queues.set(member.guild.id, job);
  pending.set(member.id, job);
  job.finally(() => pending.delete(member.id));
  return job;
}

// Who invited this member (waits briefly for a join that is still being checked)
async function inviterOf(guildId, memberId, waitMs = 0) {
  const job = pending.get(memberId);
  if (job && waitMs) {
    await Promise.race([job, new Promise((resolve) => { setTimeout(resolve, waitMs); })]);
  }
  return store.get(guildId).joins[memberId] ?? null;
}

function trackInviteCreate(invite) {
  const map = invite.guild && uses.get(invite.guild.id);
  if (map) map.set(invite.code, { uses: invite.uses ?? 0, inviterId: invite.inviterId ?? invite.inviter?.id ?? null, maxUses: invite.maxUses ?? 0 });
}

// Everyone each member brought in: inviterId -> member ids
function invitedBy(guildId) {
  const byInviter = new Map();
  for (const [memberId, join] of Object.entries(store.get(guildId).joins)) {
    if (!join.inviterId) continue;
    if (!byInviter.has(join.inviterId)) byInviter.set(join.inviterId, []);
    byInviter.get(join.inviterId).push(memberId);
  }
  return byInviter;
}

const howJoined = (join) => {
  if (!join) return 'tidak tercatat (masuk sebelum pelacak aktif, atau tidak bisa dipastikan)';
  if (join.code === VANITY) return 'lewat link custom server';
  if (join.inviterId) return `diajak <@${join.inviterId}> (kode \`${join.code}\`)`;
  return join.code ? `lewat undangan \`${join.code}\`` : 'tidak bisa dipastikan (ada yang masuk bersamaan)';
};

async function handleUndangan(interaction) {
  const { guild } = interaction;
  const sub = interaction.options.getSubcommand();
  if (!canTrack(guild)) {
    await interaction.reply({
      content: '⚠️ Pelacak undangan belum aktif: Discord hanya mengizinkan bot membaca jumlah pemakaian undangan kalau punya izin **Manage Server**. Minta admin menambahkannya ke role ChatVM, lalu undangan dicatat mulai saat itu.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (guild.members.cache.size < guild.memberCount) await guild.members.fetch().catch(() => {}); // who is still here

  if (sub === 'top') {
    const rows = [...invitedBy(guild.id)].map(([inviterId, ids]) => ({
      inviterId,
      total: ids.length,
      stayed: ids.filter((id) => guild.members.cache.has(id)).length,
    })).sort((a, b) => b.stayed - a.stayed || b.total - a.total).slice(0, TOP_SIZE);
    const medal = ['🥇', '🥈', '🥉'];
    const lines = rows.map((r, i) => `${medal[i] ?? `\`${i + 1}.\``} <@${r.inviterId}> · **${r.stayed}** orang masih di sini${r.total > r.stayed ? ` (${r.total} total)` : ''}`);
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(`📨 Paling banyak mengajak teman ke ${guild.name}`)
      .setDescription(lines.join('\n') || 'Belum ada yang tercatat. Undangan dihitung sejak pelacak aktif.')
      .setFooter({ text: 'Diurutkan dari yang diajak dan masih bertahan di server' });
    await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
    return;
  }

  // cek
  const user = interaction.options.getUser('member') ?? interaction.user;
  const join = store.get(guild.id).joins[user.id];
  const brought = invitedBy(guild.id).get(user.id) ?? [];
  const stayed = brought.filter((id) => guild.members.cache.has(id)).length;
  const member = guild.members.cache.get(user.id);
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({ name: getDisplayName(member, user), iconURL: user.displayAvatarURL() })
    .addFields(
      { name: '🚪 Masuk server', value: howJoined(join) },
      { name: '📨 Mengajak', value: brought.length ? `**${brought.length}** orang, ${stayed} masih di sini` : 'Belum ada yang tercatat' },
    );
  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function startInvites(client) {
  for (const guild of client.guilds.cache.values()) await refresh(guild);
  // Manage Server given later, or a reading failed: start counting without a restart
  setInterval(() => {
    for (const guild of client.guilds.cache.values()) if (!uses.has(guild.id)) refresh(guild);
  }, 10 * 60 * 1000);
}

module.exports = {
  trackJoin,
  inviterOf,
  trackInviteCreate,
  refresh,
  handleUndangan,
  startInvites,
  // exported for testing
  findUsedInvite,
  VANITY,
};
