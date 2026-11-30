// /sambungkata: word chain in the server's minigame channel. Each word must start with the last syllable of the
// previous one (makan → kantor → toko → ...). Words are checked against a list of Indonesian
// root words (Sastrawi, MIT license). Nobody answers within the time limit → the last player wins.
// Playing a word nothing can follow ("kata mati") wins on the spot. No AI involved.
const fs = require('node:fs');
const path = require('node:path');
const { EmbedBuilder, MessageFlags } = require('discord.js');
const { getRandomItem, getDisplayName } = require('../utils');

const TURN_MS = 30 * 1000;
const WIN_POINTS = 2;
const MAX_WORDS = 100;
const MIN_STARTERS_FOR_OPENING = 20; // the first word should be easy to continue

const WORDS = new Set(
  fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'wordlists', 'kata-dasar.txt'), 'utf8')
    .split('\n')
    .map((w) => w.trim().toLowerCase())
    .filter((w) => /^[a-z]{2,}$/.test(w)),
);

const VOWELS = 'aiueo';
const DIGRAPHS = ['ng', 'ny', 'kh', 'sy'];
const DIPHTHONGS = ['ai', 'au', 'oi', 'ei'];

// Last syllable of an Indonesian word (heuristic): makan → kan, pantai → tai, bangun → ngun, main → in
function lastSyllable(word) {
  let v = -1;
  for (let i = word.length - 1; i >= 0; i--) {
    if (VOWELS.includes(word[i])) {
      v = i;
      break;
    }
  }
  if (v < 0) return word;
  // A diphthong at the very end belongs to one syllable (pan-tai, pu-lau)
  if (v === word.length - 1 && v > 0 && DIPHTHONGS.includes(word.slice(v - 1, v + 1))) v -= 1;
  if (v === 0 || VOWELS.includes(word[v - 1])) return word.slice(v);
  const two = word.slice(v - 2, v);
  const start = v >= 2 && DIGRAPHS.includes(two) ? v - 2 : v - 1;
  return word.slice(start);
}

// How many dictionary words start with each syllable (to find openings and "kata mati")
const startersCache = new Map();
function countStarters(syllable) {
  if (!startersCache.has(syllable)) {
    let count = 0;
    for (const word of WORDS) if (word.startsWith(syllable)) count += 1;
    startersCache.set(syllable, count);
  }
  return startersCache.get(syllable);
}

function pickOpeningWord() {
  const candidates = [...WORDS].filter((w) => w.length >= 4 && w.length <= 7);
  for (let i = 0; i < 200; i++) {
    const word = getRandomItem(candidates);
    if (countStarters(lastSyllable(word)) >= MIN_STARTERS_FOR_OPENING) return word;
  }
  return 'makan';
}

// Words not in the root-word list (e.g. "makanan", "bermain") are judged by the AI: real Indonesian words
// (with affixes) count, slang, names, and made-up words don't. Verdicts are remembered.
const aiVerdicts = new Map(); // word -> boolean
const WORD_SCHEMA = {
  type: 'object',
  properties: { valid: { type: 'boolean' } },
  required: ['valid'],
  additionalProperties: false,
};

async function isValidByAi(word) {
  if (aiVerdicts.has(word)) return aiVerdicts.get(word);
  try {
    const { valid } = await require('../ai').generateJson({
      system: 'Is this a real standard Indonesian word as found in KBBI, including words with affixes (e.g. "makanan", "bermain", "kesehatan")? '
        + 'Not valid: slang, abbreviations, names, foreign words not absorbed into Indonesian, typos, made-up words.',
      content: word,
      schema: WORD_SCHEMA,
      maxTokens: 2048,
      effort: 'low',
    });
    aiVerdicts.set(word, Boolean(valid));
    if (aiVerdicts.size > 5000) aiVerdicts.delete(aiVerdicts.keys().next().value);
    return Boolean(valid);
  } catch (error) {
    require('../ai').logApiError('sambung kata word', error);
    // Without the AI the word can't be checked: accept it (not cached) rather than call a real word wrong
    return true;
  }
}

// Called from games.js (shares its one-game-per-channel lock)
async function startSambungKata(interaction, { claimChannel, releaseChannel, checkMinigameChannel }) {
  if (!(await checkMinigameChannel(interaction))) return;

  const word = pickOpeningWord();
  const game = {
    type: 'sambung',
    channel: interaction.channel,
    lastWord: word,
    syllable: lastSyllable(word),
    lastPlayer: null,
    used: new Set([word]),
    chain: [],
    timer: null,
  };
  if (!claimChannel(interaction.channelId, game)) {
    await interaction.reply({ content: 'Masih ada game yang berjalan. Selesaikan dulu ya!', flags: MessageFlags.Ephemeral });
    return;
  }
  game.release = () => releaseChannel(interaction.channelId, game);

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🔗 Sambung Kata')
    .setDescription(
      `Kata pertama: **${word}**\nKata berikutnya harus diawali **${game.syllable}**\n\n`
      + '• Ketik satu kata bahasa Indonesia (boleh berimbuhan) yang diawali suku kata terakhir kata sebelumnya\n'
      + '• Kata tidak boleh dipakai dua kali, dan tidak boleh jawab dua kali berturut-turut\n'
      + `• ${TURN_MS / 1000} detik tanpa jawaban benar → yang terakhir menjawab **menang** (+${WIN_POINTS} poin)\n`
      + '• Kasih kata yang tidak bisa disambung lagi ("kata mati") → langsung menang!',
    )
    .setFooter({ text: 'Kamus: kata dasar KBBI (Sastrawi), kata berimbuhan dinilai AI' });
  await interaction.reply({ embeds: [embed] });
  armTimer(game);
}

function armTimer(game) {
  clearTimeout(game.timer);
  game.timer = setTimeout(() => endGame(game, 'timeout').catch(console.error), TURN_MS);
}

async function endGame(game, reason) {
  clearTimeout(game.timer);
  if (!game.release()) return; // already ended
  game.ended = true;
  const { addPoint, checkAchievements } = require('./games');

  if (!game.lastPlayer) {
    await game.channel.send(`⌛ Tidak ada yang menyambung **${game.lastWord}**. Game selesai tanpa pemenang.`).catch(() => {});
    return;
  }

  let points = 0;
  for (let i = 0; i < WIN_POINTS; i++) points = addPoint(game.lastPlayer.user, game.lastPlayer.member);
  checkAchievements(game.channel.client, game.lastPlayer.user, game.lastPlayer.member);

  const why = {
    timeout: `Tidak ada yang bisa menyambung **${game.lastWord}** dalam ${TURN_MS / 1000} detik.`,
    dead: `**${game.lastWord}** adalah kata mati, tidak ada kata yang diawali **${game.syllable}**! 💀`,
    limit: `Rantainya sudah ${MAX_WORDS} kata, luar biasa!`,
  }[reason];
  const chain = game.chain.slice(-12).join(' → ');
  await game.channel.send({
    content: `🏆 ${why}\n${game.lastPlayer.user} menang! +${WIN_POINTS} poin (${points} poin bulan ini)\n`
      + `🔗 ${game.chain.length} kata: ${game.chain.length > 12 ? '… → ' : ''}${chain}`,
    allowedMentions: { users: [game.lastPlayer.user.id] },
  }).catch(() => {});
}

// Handles a message while a sambung kata game runs in the channel. Returns true if it was a game move.
async function handleSambungMessage(game, message) {
  const word = message.content.trim().toLowerCase();
  if (!/^[a-z]+$/.test(word) || !word.startsWith(game.syllable)) return false; // just chat

  if (game.lastPlayer?.user.id === message.author.id) {
    await message.react('🔁').catch(() => {});
    return true;
  }
  if (game.used.has(word)) {
    await message.react('♻️').catch(() => {});
    return true;
  }
  if (!WORDS.has(word)) {
    const expected = game.syllable;
    const valid = await isValidByAi(word);
    // Someone else answered, or the game ended, while the AI was thinking: this word is too late
    if (game.ended || game.syllable !== expected || game.used.has(word)) return true;
    if (!valid) {
      await message.react('❌').catch(() => {});
      return true;
    }
  }

  game.used.add(word);
  game.chain.push(word);
  game.lastWord = word;
  game.syllable = lastSyllable(word);
  game.lastPlayer = { user: message.author, member: message.member };
  await message.react('✅').catch(() => {});

  if (countStarters(game.syllable) === 0) {
    await endGame(game, 'dead');
  } else if (game.chain.length >= MAX_WORDS) {
    await endGame(game, 'limit');
  } else {
    armTimer(game);
    const name = getDisplayName(message.member, message.author);
    await message.channel.send({ content: `**${word}** (${name}) → berikutnya: **${game.syllable}**`, allowedMentions: { parse: [] } }).catch(() => {});
  }
  return true;
}

module.exports = { startSambungKata, handleSambungMessage, lastSyllable, countStarters, WORDS };
