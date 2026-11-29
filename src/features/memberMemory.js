// ChatVM remembers things members tell it about themselves (favorite games, rank, platform, ...),
// per server: data/guilds/<id>/memories.json. A member's memories are only ever used in that member's
// own conversations in that server. /ingatan shows them; /ingatan hapus forgets everything.
const { EmbedBuilder, MessageFlags } = require('discord.js');
const { createGuildStore } = require('../storage');
const { truncate } = require('../utils');

const MAX_FACTS = 25;
const store = createGuildStore('memories.json', () => ({ users: {} }));

function getFacts(guildId, userId) {
  return store.get(guildId).users[userId] ?? [];
}

// Adds (or refreshes) one fact; the oldest is dropped beyond MAX_FACTS
async function remember(guildId, userId, fact) {
  const text = truncate(String(fact ?? '').replace(/\s+/g, ' ').trim(), 200);
  if (text.length < 3) return 'Nothing to save.';
  const data = store.get(guildId);
  const facts = (data.users[userId] ?? []).filter((f) => f.fact.toLowerCase() !== text.toLowerCase());
  facts.push({ fact: text, at: Date.now() });
  data.users[userId] = facts.slice(-MAX_FACTS);
  await store.save(guildId);
  return 'Saved.';
}

async function forgetFact(guildId, userId, fact) {
  const data = store.get(guildId);
  const needle = String(fact ?? '').toLowerCase();
  const before = (data.users[userId] ?? []).length;
  data.users[userId] = (data.users[userId] ?? []).filter((f) => !f.fact.toLowerCase().includes(needle));
  if (!data.users[userId].length) delete data.users[userId];
  await store.save(guildId);
  return before === (data.users[userId]?.length ?? 0) ? 'No matching memory.' : 'Forgotten.';
}

// "<member_memory>" block for the chat prompt (empty if nothing is remembered)
function memoryBlock(guildId, userId) {
  const facts = getFacts(guildId, userId);
  if (!facts.length) return '';
  return `<member_memory>\nHal yang pernah diceritakan member ini kepadamu (di server ini):\n${facts.map((f) => `- ${f.fact}`).join('\n')}\n</member_memory>`;
}

// Chat tools: the AI saves or removes facts the person asking shares about themselves
const MEMORY_TOOLS = [
  {
    name: 'remember_fact',
    description: 'Save a lasting fact the person you are talking to shared about THEMSELVES, so you remember it next time: favorite games, '
      + 'rank, main platform, preferred roles, hobbies, or something they explicitly asked you to remember. Write it as a short note in '
      + 'Indonesian, e.g. "Main Valorant, rank Gold 2". Do NOT save: temporary things, facts about other people, passwords or secrets, '
      + 'addresses, phone numbers, health, religion, or other sensitive personal data. Do not mention that you used this tool.',
    input_schema: {
      type: 'object',
      properties: { fact: { type: 'string', description: 'Short note about the person, max ~150 characters' } },
      required: ['fact'],
    },
  },
  {
    name: 'forget_fact',
    description: 'Remove a saved fact about the person you are talking to, when they say it is no longer true or ask you to forget it.',
    input_schema: {
      type: 'object',
      properties: { fact: { type: 'string', description: 'Words from the fact to remove' } },
      required: ['fact'],
    },
  },
];

async function handleIngatan(interaction) {
  const { guildId } = interaction;
  const sub = interaction.options.getSubcommand();
  if (sub === 'hapus') {
    const data = store.get(guildId);
    const count = (data.users[interaction.user.id] ?? []).length;
    delete data.users[interaction.user.id];
    await store.save(guildId);
    await interaction.reply({ content: count ? `🧹 ${count} hal yang aku ingat tentang kamu sudah dihapus.` : 'Aku belum menyimpan apa pun tentang kamu.', flags: MessageFlags.Ephemeral });
    return;
  }
  const facts = getFacts(guildId, interaction.user.id);
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🧠 Yang aku ingat tentang kamu')
    .setDescription(facts.length ? facts.map((f) => `- ${f.fact}`).join('\n') : 'Belum ada. Cerita aja ke aku waktu ngobrol (misalnya game favoritmu), nanti aku ingat.')
    .setFooter({ text: 'Hanya dipakai saat kamu ngobrol denganku di server ini • hapus semua: /ingatan hapus' });
  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

module.exports = { MEMORY_TOOLS, remember, forgetFact, memoryBlock, getFacts, handleIngatan };
