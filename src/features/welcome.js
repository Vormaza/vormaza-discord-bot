// Welcome new members and say goodbye when they leave (in each server's general channel)
const { escapeMarkdown } = require('discord.js');
const { getGuildChannel } = require('../guildSettings');
const { getRandomItem, getDisplayName } = require('../utils');

// Welcome greetings (random). {user} is replaced with the new member's mention.
const WELCOME_GREETINGS = [
  'Welcome {user}!',
  'Welcome, {user}!',
  'Welcome {user} 👋',
  'Welcome to {server}, {user}!',
  'Welcome aboard, {user}!',
  'Welcome in, {user}!',
  'Halo {user}!',
  'Halo {user} 👋',
  'Halo {user}, selamat datang!',
  'Halo {user}, welcome!',
  'Halo {user}, welcome to {server}!',
  'Hai {user}!',
  'Hai {user} 👋',
  'Hai {user}, welcome!',
  'Hai {user}, selamat datang!',
  'Hi {user}, welcome!',
  'Hello {user}!',
  'Hello {user}, welcome!',
  'Hey {user}!',
  'Hey {user}, welcome!',
  'Yo {user}!',
  'Yo {user}, welcome!',
  'Selamat datang, {user}!',
  'Selamat datang di {server}, {user}!',
  'Selamat bergabung, {user}!',
  'Halo {user}, salam kenal!',
  "Glad you're here, {user}!",
  '{user} baru gabung, welcome!',
];

// Short follow-up line after the greeting (random, sometimes skipped)
const WELCOME_FOLLOWUPS = [
  'Santai aja di sini.',
  'Semoga betah.',
  'Semoga betah ya.',
  'Jangan sungkan ngobrol ya.',
  'Langsung nimbrung aja.',
  'Sini ngobrol bareng.',
  'Kenalan dulu dong.',
  'Biasa main game apa?',
  'Lagi main game apa sekarang?',
  'Tau server ini dari mana?',
  'Dari mana nih?',
  'Ditunggu di voice ya.',
  'Kalau ada yang mau ditanya, tanya aja.',
  'Kalau butuh bantuan, mention aku aja.',
  'Enjoy your stay.',
  'Make yourself at home.',
  'Feel free to say hi.',
  'Glad to have you.',
  'Good to have you here.',
  'Nice to meet you.',
  'Have fun!',
  'Take your time to look around.',
];

// Chance that a follow-up line is added (otherwise just the greeting)
const WELCOME_FOLLOWUP_CHANCE = 0.7;

// Goodbye messages (random). {user} is the member's name in bold (no ping, they already left).
const GOODBYE_MESSAGES = [
  '{user} keluar dari server. Sampai jumpa!',
  '{user} keluar. Semoga ketemu lagi!',
  'Sampai jumpa, {user}!',
  'Bye {user}, sampai ketemu lagi!',
  'Bye bye {user}!',
  'Dadah {user} 👋',
  'Goodbye {user} 👋',
  '{user} has left the server. Goodbye!',
  '{user} left the server. See you!',
  '{user} udah keluar. Take care!',
  '{user} pamit dulu. Sukses selalu!',
];

// Build a random welcome message, e.g. "Halo @user! Semoga betah."
function buildWelcomeMessage(userMention, serverName = 'server ini') {
  const greeting = getRandomItem(WELCOME_GREETINGS).replace('{user}', userMention).replace('{server}', serverName);
  if (Math.random() < WELCOME_FOLLOWUP_CHANCE) {
    return `${greeting} ${getRandomItem(WELCOME_FOLLOWUPS)}`;
  }
  return greeting;
}

function buildGoodbyeMessage(name) {
  return getRandomItem(GOODBYE_MESSAGES).replace('{user}', `**${escapeMarkdown(name)}**`);
}

// The server's general channel (null if that server hasn't set one)
function getWelcomeChannel(member) {
  return getGuildChannel(member.client, member.guild.id, 'generalChannelId');
}

// Joins/leaves feed that server's monthly report and Wrapped
function recordChange(member, type) {
  require('./activity').recordMemberChange(member.guild.id, type);
}

async function handleMemberJoin(member) {
  if (member.user?.bot) return; // don't welcome bots added by admins
  recordChange(member, 'join');
  try {
    const channel = getWelcomeChannel(member);
    if (!channel) return;
    await channel.send(buildWelcomeMessage(`${member}`, member.guild.name));
    console.log(`👋 Welcomed new member: ${member.user.tag}`);
  } catch (error) {
    console.error('Error sending welcome message:', error.message);
  }
}

async function handleMemberLeave(member) {
  if (member.user?.bot) return;
  recordChange(member, 'leave');
  try {
    const channel = getWelcomeChannel(member);
    if (!channel) return;
    const name = getDisplayName(member, member.user);
    await channel.send({ content: buildGoodbyeMessage(name), allowedMentions: { parse: [] } });
    console.log(`🚪 Member left: ${member.user?.tag ?? name}`);
  } catch (error) {
    console.error('Error sending goodbye message:', error.message);
  }
}

module.exports = { handleMemberJoin, handleMemberLeave, buildWelcomeMessage, buildGoodbyeMessage };
