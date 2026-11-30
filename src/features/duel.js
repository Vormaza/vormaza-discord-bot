// /duel: 1v1 trivia. Challenge a member; if they accept within a minute, both answer the same 5 multiple-choice
// questions with buttons. Most correct answers wins (ties go to whoever answered correctly faster).
// The winner gets 2 minigame points (only for the first few wins against the same member each day, so an alt
// can't farm points); wins/losses/draws are kept per server (data/guilds/<id>/duels.json, /duel rekor).
// The channel is only taken when the duel is accepted; a declined or ignored challenge has a cooldown.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } = require('discord.js');
const { generateJson, logApiError } = require('../ai');
const { createGuildStore } = require('../storage');
const { getDisplayName, getRandomItem } = require('../utils');
const { getWibDateKey } = require('../time');
const games = require('./games');

const ROUNDS = 5;
const ROUND_MS = 20 * 1000;
const INVITE_MS = 60 * 1000;
const PAUSE_MS = 3000;
const WIN_POINTS = 2;
const POINT_WINS_PER_PAIR_PER_DAY = 3;
const PAIR_COOLDOWN_MS = 5 * 60 * 1000; // after a declined or ignored challenge, before challenging the same member again
const LABELS = ['A', 'B', 'C', 'D'];
const COLOR = 0xe67e22;

// records: { userId: { name, wins, losses, draws } }, pointWins: { date, pairs: { "winnerId|loserId": count } }
const store = createGuildStore('duels.json', () => ({ records: {}, pointWins: { date: null, pairs: {} } }));
const duels = new Map(); // duel id -> duel
const pairCooldowns = new Map(); // `${guildId}|${challengerId}|${opponentId}` -> time the cooldown ends

const QUESTIONS_SCHEMA = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          correct_answer: { type: 'string' },
          wrong_answers: { type: 'array', items: { type: 'string' } },
        },
        required: ['question', 'correct_answer', 'wrong_answers'],
        additionalProperties: false,
      },
    },
  },
  required: ['questions'],
  additionalProperties: false,
};

async function generateQuestions(guildId, categoryKey) {
  const recent = games.recentQuestions(guildId);
  const result = await generateJson({
    system: games.QUIZ_SYSTEM_PROMPT,
    content: `Kategori: ${games.CATEGORIES[categoryKey].prompt}

Buat ${ROUNDS} soal trivia pilihan ganda yang berbeda-beda untuk duel 1 lawan 1.
- "correct_answer": jawaban yang benar. "wrong_answers": tepat 3 pilihan salah yang masuk akal.
- Semua pilihan singkat (maksimal 60 karakter) dan berbeda satu sama lain.
- Variasikan sub-topik antar soal.${recent.length ? `\n\nSoal sebelumnya (jangan diulang):\n${recent.map((q) => `- ${q}`).join('\n')}` : ''}`,
    schema: QUESTIONS_SCHEMA,
    maxTokens: 8192,
  });
  const questions = (result.questions ?? [])
    .filter((q) => q.question?.trim() && q.correct_answer?.trim() && q.wrong_answers?.length >= 3)
    .slice(0, ROUNDS)
    .map((q) => {
      const options = [q.correct_answer, ...q.wrong_answers.slice(0, 3)]
        .map((text) => ({ text: text.slice(0, 80), sort: Math.random() }))
        .sort((a, b) => a.sort - b.sort)
        .map((o) => o.text);
      return { question: q.question.slice(0, 500), options, correctIndex: options.indexOf(q.correct_answer.slice(0, 80)) };
    })
    .filter((q) => q.correctIndex >= 0 && new Set(q.options).size === 4);
  if (questions.length < ROUNDS) throw new Error('Not enough duel questions');
  questions.forEach((q) => games.rememberQuestion(guildId, q.question));
  return questions;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function inviteButtons(duel, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`duel:${duel.id}:accept`).setLabel('Terima ⚔️').setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`duel:${duel.id}:decline`).setLabel('Tolak').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
  );
}

function answerButtons(duel, round, revealed = false) {
  const q = duel.questions[round];
  return new ActionRowBuilder().addComponents(q.options.map((_, i) => {
    let style = ButtonStyle.Primary;
    if (revealed) style = i === q.correctIndex ? ButtonStyle.Success : ButtonStyle.Secondary;
    return new ButtonBuilder().setCustomId(`duel:${duel.id}:${round}:${i}`).setLabel(LABELS[i]).setStyle(style).setDisabled(revealed);
  }));
}

function finish(duel) {
  duels.delete(duel.id);
  games.releaseChannel(duel.channel.id, duel.lock);
}

// ── Challenge ─────────────────────────────────────────────

async function handleChallenge(interaction) {
  const opponent = interaction.options.getUser('lawan', true);
  const opponentMember = interaction.options.getMember('lawan');
  if (opponent.id === interaction.user.id) {
    await interaction.reply({ content: 'Masa duel sama diri sendiri 😅', flags: MessageFlags.Ephemeral });
    return;
  }
  if (opponent.bot || !opponentMember) {
    await interaction.reply({ content: 'Pilih member server ini (bukan bot) ya.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!(await games.checkMinigameChannel(interaction))) return;
  if (!interaction.channel?.permissionsFor?.(opponentMember)?.has('ViewChannel')) {
    await interaction.reply({ content: 'Dia tidak bisa melihat channel ini, jadi tidak bisa ikut duel di sini.', flags: MessageFlags.Ephemeral });
    return;
  }
  if ([...duels.values()].some((d) => d.state === 'invite' && d.guildId === interaction.guildId && d.players[0].user.id === interaction.user.id)) {
    await interaction.reply({ content: 'Tantanganmu yang sebelumnya masih menunggu jawaban.', flags: MessageFlags.Ephemeral });
    return;
  }
  const pairKey = `${interaction.guildId}|${interaction.user.id}|${opponent.id}`;
  if ((pairCooldowns.get(pairKey) ?? 0) > Date.now()) {
    await interaction.reply({ content: 'Tunggu beberapa menit sebelum menantang dia lagi ya.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (games.hasActiveGame(interaction.channelId)) {
    await interaction.reply({ content: 'Masih ada game yang berjalan di sini. Selesaikan dulu ya!', flags: MessageFlags.Ephemeral });
    return;
  }

  const duel = {
    id: interaction.id,
    guildId: interaction.guildId,
    channel: interaction.channel,
    categoryKey: interaction.options.getString('kategori') ?? getRandomItem(Object.keys(games.CATEGORIES)),
    players: [
      { user: interaction.user, member: interaction.member, name: getDisplayName(interaction.member, interaction.user), score: 0, time: 0 },
      { user: opponent, member: opponentMember, name: getDisplayName(opponentMember, opponent), score: 0, time: 0 },
    ],
    state: 'invite',
    lock: { type: 'duel' },
    pairKey,
  };
  duels.set(duel.id, duel);

  try {
    await interaction.reply({
      content: `⚔️ <@${opponent.id}>, kamu ditantang **duel trivia** oleh **${duel.players[0].name}**! `
        + `${ROUNDS} soal ${games.CATEGORIES[duel.categoryKey].label}. Terima dalam 1 menit?`,
      components: [inviteButtons(duel)],
      allowedMentions: { users: [opponent.id] },
    });
  } catch (error) {
    finish(duel);
    throw error;
  }
  duel.inviteInteraction = interaction;
  duel.inviteTimer = setTimeout(() => {
    if (duel.state !== 'invite' || duels.get(duel.id) !== duel) return;
    pairCooldowns.set(duel.pairKey, Date.now() + PAIR_COOLDOWN_MS);
    finish(duel);
    interaction.editReply({ content: `⌛ Tantangan duel untuk **${duel.players[1].name}** kedaluwarsa.`, components: [inviteButtons(duel, true)], allowedMentions: { parse: [] } }).catch(() => {});
  }, INVITE_MS);
}

async function handleInviteButton(interaction, duel, action) {
  if (interaction.user.id !== duel.players[1].user.id) {
    await interaction.reply({ content: 'Tantangan ini bukan untukmu.', flags: MessageFlags.Ephemeral });
    return;
  }
  clearTimeout(duel.inviteTimer);
  if (action === 'decline') {
    duel.state = 'done';
    pairCooldowns.set(duel.pairKey, Date.now() + PAIR_COOLDOWN_MS);
    finish(duel);
    await interaction.update({ content: `🏳️ **${duel.players[1].name}** menolak tantangan duel.`, components: [inviteButtons(duel, true)], allowedMentions: { parse: [] } });
    return;
  }
  // The channel is taken only now; if another game started meanwhile, the challenge is called off
  if (!games.claimChannel(duel.channel.id, duel.lock)) {
    duel.state = 'done';
    finish(duel);
    await interaction.update({ content: 'Ada game lain yang sedang jalan di channel ini, duelnya batal. Coba tantang lagi nanti ya.', components: [inviteButtons(duel, true)], allowedMentions: { parse: [] } });
    return;
  }
  duel.state = 'loading';
  try {
    await interaction.update({ content: `⚔️ **${duel.players[0].name}** vs **${duel.players[1].name}**! Menyiapkan soal...`, components: [], allowedMentions: { parse: [] } });
  } catch (error) {
    finish(duel); // never leave #minigames locked
    throw error;
  }
  try {
    duel.questions = await generateQuestions(duel.guildId, duel.categoryKey);
  } catch (error) {
    logApiError('duel', error);
    finish(duel);
    const limits = require('../aiLimits');
    await duel.channel.send(error instanceof limits.AIBudgetError ? limits.limitMessage(null) : 'Gagal bikin soal duel, coba lagi ya 🙏').catch(() => {});
    return;
  }
  runRounds(duel).catch((error) => {
    console.error('Duel failed:', error.message);
    finish(duel);
  });
}

// ── Rounds ────────────────────────────────────────────────

async function runRounds(duel) {
  duel.state = 'playing';
  for (let round = 0; round < ROUNDS; round++) {
    const q = duel.questions[round];
    duel.round = { index: round, answers: new Map(), startedAt: Date.now() };
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`⚔️ Soal ${round + 1}/${ROUNDS}`)
      .setDescription(`**${q.question}**\n\n${q.options.map((o, i) => `**${LABELS[i]}.** ${o}`).join('\n')}`)
      .setFooter({ text: `${duel.players[0].name} ${duel.players[0].score} - ${duel.players[1].score} ${duel.players[1].name} • ${ROUND_MS / 1000} detik` });
    const message = await duel.channel.send({ embeds: [embed], components: [answerButtons(duel, round)] });

    await new Promise((resolve) => {
      duel.round.done = resolve;
      duel.round.timer = setTimeout(resolve, ROUND_MS);
    });
    clearTimeout(duel.round.timer);
    duel.round.closed = true; // late clicks are told the question is over

    const results = duel.players.map((p) => {
      const answer = duel.round.answers.get(p.user.id);
      if (answer?.index === q.correctIndex) {
        p.score += 1;
        p.time += answer.ms;
        return `✅ ${p.name} (${(answer.ms / 1000).toFixed(1)} dtk)`;
      }
      return answer ? `❌ ${p.name} (${LABELS[answer.index]})` : `⌛ ${p.name} tidak menjawab`;
    });
    embed.setDescription(`${embed.data.description}\n\nJawaban: **${LABELS[q.correctIndex]}. ${q.options[q.correctIndex]}**\n${results.join('\n')}`)
      .setFooter({ text: `${duel.players[0].name} ${duel.players[0].score} - ${duel.players[1].score} ${duel.players[1].name}` });
    await message.edit({ embeds: [embed], components: [answerButtons(duel, round, true)] }).catch(() => {});
    if (round < ROUNDS - 1) await sleep(PAUSE_MS);
  }
  duel.state = 'done';
  await announceResult(duel);
  finish(duel);
}

async function handleAnswerButton(interaction, duel, roundText, indexText) {
  const player = duel.players.find((p) => p.user.id === interaction.user.id);
  if (!player) {
    await interaction.reply({ content: 'Ini duel orang lain, nonton aja ya 🍿', flags: MessageFlags.Ephemeral });
    return;
  }
  const round = duel.round;
  if (duel.state !== 'playing' || !round || round.closed || round.index !== Number(roundText)) {
    await interaction.reply({ content: 'Soal ini sudah selesai.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (round.answers.has(player.user.id)) {
    await interaction.reply({ content: 'Kamu sudah menjawab soal ini.', flags: MessageFlags.Ephemeral });
    return;
  }
  const index = Number(indexText);
  round.answers.set(player.user.id, { index, ms: Date.now() - round.startedAt });
  await interaction.reply({ content: `Jawabanmu: **${LABELS[index]}**`, flags: MessageFlags.Ephemeral });
  if (round.answers.size === duel.players.length) round.done?.();
}

// ── Result & records ──────────────────────────────────────

async function announceResult(duel) {
  const [a, b] = duel.players;
  let winner = null;
  if (a.score !== b.score) winner = a.score > b.score ? a : b;
  else if (a.score > 0 && a.time !== b.time) winner = a.time < b.time ? a : b;
  const loser = winner && (winner === a ? b : a);

  const data = store.get(duel.guildId);
  for (const p of duel.players) {
    const record = data.records[p.user.id] ??= { name: p.name, wins: 0, losses: 0, draws: 0 };
    record.name = p.name;
    if (!winner) record.draws += 1;
    else if (p === winner) record.wins += 1;
    else record.losses += 1;
  }
  await store.save(duel.guildId).catch((error) => console.error('Error saving duels:', error.message));

  let text;
  if (!winner) {
    text = `🤝 **Seri!** ${a.name} ${a.score} - ${b.score} ${b.name}`;
  } else {
    const tiebreak = a.score === b.score ? ' (menang tipis karena lebih cepat)' : '';
    text = `🏆 **${winner.name}** menang duel lawan **${loser.name}**, ${winner.score} - ${loser.score}${tiebreak}!`;
    // Points only for the first few wins against the same member today
    const today = getWibDateKey();
    if (data.pointWins?.date !== today) data.pointWins = { date: today, pairs: {} };
    const pair = `${winner.user.id}|${loser.user.id}`;
    if ((data.pointWins.pairs[pair] ?? 0) < POINT_WINS_PER_PAIR_PER_DAY) {
      data.pointWins.pairs[pair] = (data.pointWins.pairs[pair] ?? 0) + 1;
      const points = games.addPoint(winner.user, winner.member, WIN_POINTS);
      games.checkAchievements(duel.channel.client, winner.user, winner.member);
      text += ` +${WIN_POINTS} poin (${points} poin bulan ini)`;
    } else {
      text += ' (poin duel lawan dia hari ini sudah maksimal)';
    }
    await store.save(duel.guildId).catch(() => {});
  }
  await duel.channel.send({ content: text, allowedMentions: { parse: [] } }).catch(() => {});
}

async function handleRecords(interaction) {
  const ranking = Object.entries(store.get(interaction.guildId).records)
    .map(([id, r]) => ({ id, ...r }))
    .filter((r) => r.wins + r.losses + r.draws > 0)
    .sort((x, y) => y.wins - x.wins || x.losses - y.losses)
    .slice(0, 10);
  const medals = ['🥇', '🥈', '🥉'];
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('⚔️ Rekor Duel')
    .setDescription(ranking.length
      ? ranking.map((r, i) => `${medals[i] ?? `**${i + 1}.**`} <@${r.id}> — **${r.wins}** menang, ${r.losses} kalah${r.draws ? `, ${r.draws} seri` : ''}`).join('\n')
      : 'Belum ada duel. Tantang temanmu pakai `/duel tantang`!');
  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

// ── Routing ───────────────────────────────────────────────

async function handleDuel(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === 'rekor') return handleRecords(interaction);
  return handleChallenge(interaction);
}

async function handleDuelButton(interaction) {
  const [, duelId, first, second] = interaction.customId.split(':');
  const duel = duels.get(duelId);
  if (!duel) {
    await interaction.reply({ content: 'Duel ini sudah selesai.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (first === 'accept' || first === 'decline') {
    if (duel.state !== 'invite') {
      await interaction.reply({ content: 'Tantangan ini sudah dijawab.', flags: MessageFlags.Ephemeral });
      return;
    }
    await handleInviteButton(interaction, duel, first);
    return;
  }
  await handleAnswerButton(interaction, duel, first, second);
}

module.exports = { handleDuel, handleDuelButton, generateQuestions, announceResult };
