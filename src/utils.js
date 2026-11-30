// Small shared helpers

function getRandomItem(array) {
  return array[Math.floor(Math.random() * array.length)];
}

// Don't cut between the two halves of an emoji (a UTF-16 surrogate pair):
// a broken emoji makes the request JSON invalid for the Claude API
function safeCutIndex(text, index) {
  const code = text.charCodeAt(index - 1);
  return code >= 0xd800 && code <= 0xdbff ? index - 1 : index;
}

function truncate(text, maxLength) {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, safeCutIndex(text, maxLength - 1))}…`;
}

// Name shown in the server (nickname > global name > username)
// How the bot names a member: their username (handle), not a server nickname or display name
function getDisplayName(member, user) {
  return user?.username ?? member?.user?.username ?? member?.displayName ?? 'Seseorang';
}

function getAuthorName(message) {
  return getDisplayName(message.member, message.author);
}

// True when the message explicitly mentions the bot (user mention or the bot's own role)
function isBotMentioned(message, client) {
  if (new RegExp(`<@!?${client.user.id}>`).test(message.content)) return true;
  const botRoleId = message.guild?.members.me?.roles.botRole?.id;
  return Boolean(botRoleId && message.content.includes(`<@&${botRoleId}>`));
}

// True if the message replies to one of ChatVM's chat answers (a bot reply without embeds), so a game
// running in the channel doesn't swallow a conversation with the bot. Replies to game posts don't count.
async function isReplyToBotChat(message, client) {
  if (!message.reference?.messageId) return false;
  const replied = await message.fetchReference().catch(() => null);
  return Boolean(replied && replied.author?.id === client.user.id && replied.reference && !replied.embeds?.length);
}

// "09.21" in Indonesian time
function formatTime(date) {
  return date.toLocaleTimeString('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// One-line, readable version of a message (for chat history and summaries)
// Message text with user mentions as @username (handles, not nicknames); roles, channels and emoji made readable
function readableContent(message) {
  if (typeof message.content !== 'string' || !message.content) return message.cleanContent ?? '';
  const withHandles = message.content.replace(/<@!?(\d+)>/g, (match, id) => {
    const user = message.mentions?.users?.get(id);
    return user ? `@${user.username}` : match;
  });
  try {
    return require('discord.js').cleanContent(withHandles, message.channel);
  } catch {
    return withHandles;
  }
}

function describeMessage(message, maxLength = 400) {
  const parts = [];
  const content = readableContent(message);
  if (content) parts.push(content);

  const imageCount = message.attachments.filter((a) => a.contentType?.startsWith('image/')).size;
  const fileCount = message.attachments.size - imageCount;
  if (imageCount) parts.push(`[${imageCount} gambar]`);
  if (fileCount) parts.push(`[${fileCount} file]`);
  if (message.stickers.size) parts.push(`[stiker: ${message.stickers.map((s) => s.name).join(', ')}]`);

  if (!content && message.embeds.length) {
    const embed = message.embeds[0];
    const embedText = [embed.title, embed.description].filter(Boolean).join(' - ');
    if (embedText) parts.push(`[embed] ${embedText}`);
  }

  // Tag-like text ("</recent_chat>") can't close or fake the prompt's own sections. Mentions, emoji and
  // timestamps (<@id>, <:name:id>, <t:...>) don't start with a letter and are left alone.
  return truncate(parts.join(' ').replace(/\s+/g, ' ').replace(/<(\/?[a-z_]{2,})(?=[\s>])/gi, '‹$1').trim(), maxLength);
}

// Discord messages are limited to 2000 characters
function splitMessage(text, maxLength = 2000) {
  const chunks = [];
  let remaining = text;

  while (remaining.length > maxLength) {
    let cut = remaining.lastIndexOf('\n', maxLength);
    if (cut < maxLength / 2) cut = remaining.lastIndexOf(' ', maxLength);
    if (cut < maxLength / 2) cut = safeCutIndex(remaining, maxLength);
    chunks.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}

module.exports = {
  getRandomItem,
  truncate,
  getDisplayName,
  getAuthorName,
  isBotMentioned,
  isReplyToBotChat,
  formatTime,
  describeMessage,
  splitMessage,
};
