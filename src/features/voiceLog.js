// Voice log: when someone joins, leaves, or moves between voice channels, a short line is posted in that
// voice channel's own text chat. Members are mentioned without a ping, and leaving shows how long they stayed.
// On by default; admins switch it off per server with /pengaturan fitur.
const { MessageFlags, PermissionFlagsBits } = require('discord.js');
const { createGuildStore } = require('../storage');
const { getSetting, setSetting } = require('../guildSettings');

// Per server: { [userId]: { channelId, since, approx } }, kept on disk so a restart doesn't reset sessions
const store = createGuildStore('voice-sessions.json', () => ({}));

// Someone hopping in and out quickly gets at most this many lines per minute (sessions are still tracked)
const MAX_LINES_PER_MINUTE = 6;
const recentLines = new Map(); // `${guildId}:${userId}` → timestamps

function isEnabled(guildId) {
  return getSetting(guildId, 'voiceLog') !== false;
}

async function setEnabled(guildId, enabled) {
  await setSetting(guildId, 'voiceLog', enabled ? true : false);
}

// "45 detik", "3 menit 12 detik", "1 jam 5 menit"
function formatSession(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) return minutes ? `${hours} jam ${minutes} menit` : `${hours} jam`;
  if (minutes) return seconds ? `${minutes} menit ${seconds} detik` : `${minutes} menit`;
  return `${seconds} detik`;
}

// Each log is two lines: who did what on top, then a small grey line ("-#" subtext) with when it
// happened and, on the way out, how long they stayed
function logLine(headline, session) {
  const details = [`🕒 <t:${Math.floor(Date.now() / 1000)}:R>`];
  if (session) {
    const length = formatSession(Date.now() - session.since);
    // Started before the bot came back online: the real session is at least this long
    details.push(`⏱️ Sesi ${session.approx ? `${length}+` : length}`);
  }
  return `${headline}\n-# ${details.join(' · ')}`;
}

function underLimit(guildId, userId) {
  const key = `${guildId}:${userId}`;
  const now = Date.now();
  // Forget people who haven't moved in the last minute, so the map stays small
  if (recentLines.size > 500) {
    for (const [k, list] of recentLines) if (!list.some((t) => now - t < 60 * 1000)) recentLines.delete(k);
  }
  const times = (recentLines.get(key) ?? []).filter((t) => now - t < 60 * 1000);
  if (times.length >= MAX_LINES_PER_MINUTE) {
    recentLines.set(key, times);
    return false;
  }
  times.push(now);
  recentLines.set(key, times);
  return true;
}

// Visible to everyone in the server (@everyone can view it)
function isPublic(channel) {
  const everyone = channel?.guild?.roles?.everyone;
  return Boolean(everyone && channel.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel));
}

// Post one line in a voice channel's text chat (skipped quietly if the bot can't write there)
async function post(channel, content) {
  if (!channel?.isTextBased?.()) return;
  const me = channel.guild.members.me;
  if (!me || !channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) return;
  await channel.send({ content, allowedMentions: { parse: [] }, flags: MessageFlags.SuppressNotifications })
    .catch((error) => console.error('Voice log send failed:', error.message));
}

async function handleVoiceLog(oldState, newState) {
  const from = oldState.channelId;
  const to = newState.channelId;
  if (from === to) return; // mute, deafen, camera, or stream changes
  const guild = newState.guild;
  const userId = newState.id;
  const member = newState.member ?? oldState.member;
  if (member?.user?.bot) return;

  const sessions = store.get(guild.id);
  const previous = sessions[userId];
  if (to) sessions[userId] = { channelId: to, since: Date.now() };
  else delete sessions[userId];
  store.save(guild.id).catch(() => {});

  if (!isEnabled(guild.id) || !underLimit(guild.id, userId)) return;
  const who = `<@${userId}>`;
  // Only count the session if it belongs to the channel they just left
  const session = previous?.channelId === from ? previous : null;
  const fromChannel = from ? guild.channels.cache.get(from) : null;
  const toChannel = to ? guild.channels.cache.get(to) : null;
  const joined = logLine(`🟢 ${who} **masuk**`);
  const left = logLine(`🔴 ${who} **keluar**`, session);

  if (from && to) {
    // A hidden channel is never named in the other channel's chat (it would show where someone went)
    await post(fromChannel, isPublic(toChannel) ? logLine(`🔀 ${who} **pindah** ke <#${to}>`, session) : left);
    await post(toChannel, isPublic(fromChannel) ? logLine(`🟢 ${who} **masuk** dari <#${from}>`) : joined);
  } else if (to) {
    await post(toChannel, joined);
  } else {
    await post(fromChannel, left);
  }
}

// After a restart: keep sessions of people still in the same channel, start new (approximate) ones
// for people already in voice, and drop people who left while the bot was offline
async function startVoiceLog(client) {
  for (const guild of client.guilds.cache.values()) {
    const saved = store.get(guild.id);
    const next = {};
    for (const state of guild.voiceStates.cache.values()) {
      if (!state.channelId || state.member?.user?.bot) continue;
      const old = saved[state.id];
      // Kept sessions are marked approximate too: they may have left and come back while the bot was off
      next[state.id] = old?.channelId === state.channelId ? { ...old, approx: true } : { channelId: state.channelId, since: Date.now(), approx: true };
    }
    store.set(guild.id, next);
    await store.save(guild.id).catch(() => {});
  }
}

module.exports = { handleVoiceLog, startVoiceLog, isEnabled, setEnabled, formatSession };
