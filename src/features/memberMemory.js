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

// Data that must never be stored, whatever the AI decides: emails, phone/ID/card numbers, links, secrets
const SENSITIVE = [
  /[^\s@]+@[^\s@]+\.[a-z]{2,}/i,
  /(?:\d[\s.-]?){8,}/,
  /https?:\/\/|www\./i,
  /\b(password|passwd|sandi|kata sandi|otp|api key|nik|ktp|rekening|alamat rumah)\b/i,
  // Street-level addresses
  /\b(jl\.?|jln\.?|jalan)\s+[a-z0-9]|\b(rt|rw)\s*\.?\s*\d/i,
  // Health, religion, sexuality: personal enough that the bot shouldn't keep them
  /\b(agama|penyakit|sakit|diagnosa|depresi|hamil|hiv|gay|lesbi|lesbian|biseks|biseksual|transgender)\b/i,
];

const words = (text) => String(text ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .split(/[^a-z0-9]+/).filter((w) => w.length >= 3);

// Filler words that say nothing about the person (Indonesian and English)
const STOPWORDS = new Set(`yang dan aku saya gue gua kamu dia mereka kita kami ini itu ada dengan untuk dari pada juga sama tapi atau
karena jadi udah sudah belum bisa mau lagi gak nggak enggak tidak kok sih deh dong nih aja saja banget pernah akan bakal biar
kalau kalo kayak kaya seperti cuma hanya buat sama gimana kenapa apa siapa mana kapan the and you are for with that this have
not but was can its his her they what when how chatvm bot`.split(/\s+/));

const contentWords = (text) => words(text).filter((w) => !STOPWORDS.has(w));
const sameWord = (a, b) => a === b || (b.length >= 4 && a.startsWith(b)) || (a.length >= 4 && b.startsWith(a));

// A fact must come from what the member themself wrote now: at least half of its meaningful words (short forms
// like "valo" for "valorant" count) must be in their own message, so text from someone else, or an instruction
// hidden in chat, can't plant memories about them
function isFromOwnMessage(fact, ownText) {
  const own = contentWords(ownText);
  const factWords = [...new Set(contentWords(fact))];
  if (!own.length || !factWords.length) return false;
  const matched = factWords.filter((w) => own.some((o) => sameWord(w, o))).length;
  return matched >= Math.max(1, Math.ceil(factWords.length / 2));
}

// Adds (or refreshes) one fact; the oldest is dropped beyond MAX_FACTS.
// `ownText` (the member's own message) is checked when given.
async function remember(guildId, userId, fact, ownText = null) {
  const text = truncate(String(fact ?? '').replace(/\s+/g, ' ').trim(), 200);
  if (text.length < 3) return 'Nothing to save.';
  if (SENSITIVE.some((pattern) => pattern.test(text))) return 'Not saved: personal or sensitive data is never stored.';
  if (ownText !== null && !isFromOwnMessage(text, ownText)) {
    return 'Not saved: only save facts the person wrote about themselves in their own message.';
  }
  const data = store.get(guildId);
  const facts = (data.users[userId] ?? []).filter((f) => f.fact.toLowerCase() !== text.toLowerCase());
  facts.push({ fact: text, at: Date.now() });
  data.users[userId] = facts.slice(-MAX_FACTS);
  await store.save(guildId);
  return 'Saved.';
}

// Removes the facts that contain every given word (whole words, at least one of 3+ letters)
async function forgetFact(guildId, userId, fact) {
  const data = store.get(guildId);
  const needle = words(fact);
  if (!needle.length) return 'Give a few specific words from the fact to remove.';
  const before = (data.users[userId] ?? []).length;
  data.users[userId] = (data.users[userId] ?? []).filter((f) => {
    const have = new Set(words(f.fact));
    return !needle.every((w) => have.has(w));
  });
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
