// Server knowledge for the AI chat: rules (#rules), self-roles (Channels & Roles menu),
// and public channels with their topics. Refreshed every few hours.
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { YOIGAN_GUILD_ID, RULES_CHANNEL_ID } = require('../config');
const { truncate } = require('../utils');

const REFRESH_MS = 6 * 60 * 60 * 1000;
const MAX_RULES_CHARS = 5000;

let serverInfo = '';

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

async function readRules(client) {
  const channel = await client.channels.fetch(RULES_CHANNEL_ID).catch(() => null);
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

// Channels everyone can see, grouped by category, with their topics
function listPublicChannels(guild) {
  const everyone = guild.roles.everyone;
  const isPublic = (channel) => channel.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel);

  const channels = [...guild.channels.cache.values()]
    .filter((c) => [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildVoice].includes(c.type))
    .filter(isPublic)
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

async function refreshServerInfo(client) {
  const guild = client.guilds.cache.get(YOIGAN_GUILD_ID);
  if (!guild) return;

  try {
    const [rules, selfRoles] = await Promise.all([readRules(client), readSelfRoles(guild)]);
    const sections = [
      rules && `RULES (dari #rules):\n${rules}`,
      selfRoles && `SELF-ROLES (diambil sendiri lewat menu "Channels & Roles": klik nama server di kiri atas → Channels & Roles):\n${selfRoles}`,
      `CHANNEL PUBLIK:\n${listPublicChannels(guild)}`,
    ].filter(Boolean);

    serverInfo = sections.join('\n\n');
    console.log(`📚 Server info loaded (${serverInfo.length} chars)`);
  } catch (error) {
    console.error('Error loading server info:', error.message);
  }
}

const LINKABLE_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildVoice];
// Letters and digits only: "🤖)bots" -> "bots", "minecraft-smp" -> "minecraftsmp"
const channelKey = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// Safety net for AI replies: turns plain "#bots" / "#🤖) bots" / "#minecraft-smp" into a clickable <#id>.
// Only public channels, and only names that match exactly one channel.
function linkChannelNames(text, guild) {
  if (!guild || !text.includes('#')) return text;
  const everyone = guild.roles.everyone;
  const byKey = new Map();
  for (const channel of guild.channels.cache.values()) {
    if (!LINKABLE_TYPES.includes(channel.type)) continue;
    if (!channel.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel)) continue;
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
  return guildId === YOIGAN_GUILD_ID ? serverInfo : '';
}

async function startServerInfo(client) {
  await refreshServerInfo(client);
  setInterval(() => refreshServerInfo(client), REFRESH_MS);
}

module.exports = { startServerInfo, getServerInfo, refreshServerInfo, linkChannelNames };
