// Server knowledge for the AI chat, per server: rules (the server's rules channel), self-roles
// (Channels & Roles menu), and channels with their topics. Refreshed every few hours.
// Each server only ever gets its own info.
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { getGuildChannel } = require('../guildSettings');
const { truncate } = require('../utils');

const REFRESH_MS = 6 * 60 * 60 * 1000;
const MAX_RULES_CHARS = 5000;

const serverInfoByGuild = new Map(); // guildId -> text

// Discord markup -> plain text the AI can read
function cleanText(text) {
  return text
    .replace(/<a?:\w+:\d+>/g, '') // custom emoji
    .replace(/<id:customize>/g, 'menu "Channels & Roles" (klik nama server di kiri atas → Channels & Roles)')
    .replace(/<id:browse>/g, 'menu "Browse Channels"')
    .replace(/[ㅤㅤ]/g, ' ') // invisible filler characters
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function readRules(client, guildId) {
  const channel = getGuildChannel(client, guildId, 'rulesChannelId');
  if (!channel?.isTextBased()) return '';

  const messages = await channel.messages.fetch({ limit: 20 });
  const text = [...messages.values()]
    .reverse()
    .map((m) => [
      m.content,
      ...m.embeds.map((e) => [
        e.title,
        e.description,
        ...e.fields.map((f) => `${f.name}: ${f.value}`),
      ].filter(Boolean).join('\n')),
    ].filter(Boolean).join('\n'))
    .join('\n\n');

  return truncate(cleanText(text), MAX_RULES_CHARS);
}

// Self-roles members can pick in the "Channels & Roles" (onboarding) menu
async function readSelfRoles(guild) {
  try {
    const onboarding = await guild.fetchOnboarding();
    return onboarding.prompts.map((prompt) => {
      const options = prompt.options.map((option) => {
        const roles = option.roles.map((r) => r.name).join(', ');
        return `  - ${option.title}${option.description ? ` (${option.description})` : ''}${roles ? ` → role: ${roles}` : ''}`;
      });
      return `- ${prompt.title}\n${options.join('\n')}`;
    }).join('\n');
  } catch {
    return '';
  }
}

// Channels members can see: the public ones, or (in a server whose channels are all role-locked, e.g.
// after verification) the ones the usual member role can see. Never the bot's own view, which includes
// staff channels. Only this server's channels.
function visibleChannels(guild, types) {
  const everyone = guild.roles.everyone;
  const all = [...guild.channels.cache.values()].filter((c) => types.includes(c.type));
  const canView = (role) => (c) => c.permissionsFor(role)?.has(PermissionFlagsBits.ViewChannel);
  const publicOnes = all.filter(canView(everyone));
  if (publicOnes.length) return publicOnes;
  // The role most members have, ignoring staff and bot roles
  const memberRole = [...guild.roles.cache.values()]
    .filter((r) => r.id !== guild.id && !r.managed
      && !r.permissions.has(PermissionFlagsBits.Administrator) && !r.permissions.has(PermissionFlagsBits.ManageGuild)
      && !r.permissions.has(PermissionFlagsBits.ManageMessages))
    .sort((a, b) => b.members.size - a.members.size)[0];
  return memberRole?.members.size ? all.filter(canView(memberRole)) : [];
}

// Channels grouped by category, with their topics
function listPublicChannels(guild) {
  const channels = visibleChannels(guild, [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildVoice])
    .sort((a, b) => (a.parent?.rawPosition ?? -1) - (b.parent?.rawPosition ?? -1) || a.rawPosition - b.rawPosition);

  const lines = [];
  let currentCategory;
  for (const channel of channels) {
    const category = channel.parent?.name ?? 'Tanpa kategori';
    if (category !== currentCategory) {
      lines.push(`[${cleanText(category)}]`);
      currentCategory = category;
    }
    const kind = channel.type === ChannelType.GuildVoice ? ' (voice)' : '';
    const topic = channel.topic ? ` — ${truncate(cleanText(channel.topic).replace(/\n/g, ' '), 120)}` : '';
    // The AI copies the <#id> code so the channel shows up as a clickable link
    lines.push(`<#${channel.id}> = #${channel.name}${kind}${topic}`);
  }
  return lines.join('\n');
}

async function refreshGuildInfo(client, guild) {
  try {
    const [rules, selfRoles] = await Promise.all([readRules(client, guild.id), readSelfRoles(guild)]);
    const sections = [
      `NAMA SERVER: ${guild.name}`,
      rules && `RULES (dari channel rules):\n${rules}`,
      selfRoles && `SELF-ROLES (diambil sendiri lewat menu "Channels & Roles": klik nama server di kiri atas → Channels & Roles):\n${selfRoles}`,
      `CHANNEL:\n${listPublicChannels(guild)}`,
    ].filter(Boolean);
    serverInfoByGuild.set(guild.id, sections.join('\n\n'));
  } catch (error) {
    console.error('Error loading server info:', error.message);
  }
}

async function refreshServerInfo(client) {
  for (const guild of client.guilds.cache.values()) await refreshGuildInfo(client, guild);
  console.log(`📚 Server info loaded for ${serverInfoByGuild.size} server(s)`);
}

const LINKABLE_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildVoice];
// Letters and digits only: "🤖)bots" -> "bots", "minecraft-smp" -> "minecraftsmp"
const channelKey = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// Safety net for AI replies: turns plain "#bots" / "#🤖) bots" / "#minecraft-smp" into a clickable <#id>.
// Only public channels, and only names that match exactly one channel.
function linkChannelNames(text, guild) {
  if (!guild || !text.includes('#')) return text;
  const byKey = new Map();
  for (const channel of visibleChannels(guild, LINKABLE_TYPES)) {
    const key = channelKey(channel.name);
    if (key) byKey.set(key, byKey.has(key) ? null : channel); // null = ambiguous
  }

  // "#", optional emoji/symbol prefix like "🤖)" (maybe followed by a space), then the name
  return text.replace(
    /(^|[^<\w&])#([^\s\p{L}\p{N}#<>`]{0,8}) ?([\p{L}\p{N}][\p{L}\p{N}_-]*)/gu,
    (match, before, prefix, name) => {
      const channel = byKey.get(channelKey(name));
      return channel ? `${before}<#${channel.id}>` : match;
    },
  );
}

function getServerInfo(guildId) {
  return serverInfoByGuild.get(guildId) ?? '';
}

async function startServerInfo(client) {
  await refreshServerInfo(client);
  setInterval(() => refreshServerInfo(client), REFRESH_MS);
}

module.exports = { startServerInfo, getServerInfo, refreshServerInfo, linkChannelNames };
