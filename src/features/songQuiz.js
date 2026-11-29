// /tebaklagu: a song-guessing game in voice. The bot plays a 15-second clip of a popular song,
// players type the title in #minigames, the first correct answer gets a point
// (shared with /tebak and /trivia scores). Songs are picked by Claude and found on YouTube.
const { spawn, execFile } = require('node:child_process');
const { EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const {
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
} = require('@discordjs/voice');
const { generateJson, logApiError } = require('../ai');
const { YTDLP_PATH, FFMPEG_PATH } = require('../config');
const { getDisplayName, isBotMentioned, isReplyToBotChat } = require('../utils');
const music = require('./music');
const games = require('./games');

// Loaded lazily to avoid a circular require
const checkAchievements = (...args) => require('./achievements').checkAchievements(...args);

const CLIP_SECONDS = 15;
const ROUND_MS = 30 * 1000; // time to answer, counted from when the clip starts
const HINT_AFTER_MS = 15 * 1000;
const PAUSE_BETWEEN_ROUNDS_MS = 4 * 1000;
const DEFAULT_ROUNDS = 5;
const RECENT_SONG_LIMIT = 80;
const COLOR = 0x9b59b6;

const GENRES = {
  campur: { label: 'Campur', prompt: 'campuran lagu pop Indonesia dan internasional yang sangat terkenal' },
  indonesia: { label: 'Pop Indonesia', prompt: 'lagu pop Indonesia yang sangat terkenal (berbagai era, termasuk yang viral beberapa tahun terakhir)' },
  internasional: { label: 'Internasional', prompt: 'lagu pop internasional berbahasa Inggris yang sangat terkenal' },
  kpop: { label: 'K-Pop', prompt: 'lagu K-Pop yang sangat terkenal' },
  anime: { label: 'Anime', prompt: 'lagu opening atau ending anime yang sangat terkenal' },
  nostalgia: { label: 'Nostalgia 2000-an', prompt: 'lagu Indonesia dan internasional yang hits tahun 2000-an' },
};
const GENRE_CHOICES = Object.entries(GENRES).map(([value, { label }]) => ({ name: label, value }));

const SONG_SCHEMA = {
  type: 'object',
  properties: {
    songs: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          artist: { type: 'string' },
          aliases: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'artist', 'aliases'],
        additionalProperties: false,
      },
    },
  },
  required: ['songs'],
  additionalProperties: false,
};

const SONG_SYSTEM_PROMPT = `Kamu memilih lagu untuk permainan tebak judul lagu di komunitas Discord Indonesia.
- Pilih lagu yang benar-benar terkenal dan pasti ada di YouTube, dengan penyanyi dan tahun yang beragam.
- "title": judul asli lagu, persis. "artist": penyanyi atau band utama.
- "aliases": variasi judul yang juga pantas dianggap benar (judul pendek yang sering dipakai orang, versi tanpa tanda baca, terjemahan populer). Boleh kosong.
- Hindari lagu dengan lirik vulgar atau menyinggung, dan jangan ulangi lagu di daftar "lagu sebelumnya".`;

const sessions = new Map(); // guildId -> session
const recentSongsByGuild = new Map(); // guildId -> recent songs (never shared between servers)

// ── Songs ─────────────────────────────────────────────────

async function pickSongs(guildId, genreKey, count) {
  const recentSongs = recentSongsByGuild.get(guildId) ?? [];
  const previous = recentSongs.length ? `\n\nLagu sebelumnya (jangan diulang):\n${recentSongs.map((s) => `- ${s}`).join('\n')}` : '';
  const result = await generateJson({
    system: SONG_SYSTEM_PROMPT,
    content: `Buat daftar ${count} lagu. Genre: ${GENRES[genreKey].prompt}.${previous}`,
    schema: SONG_SCHEMA,
    effort: 'low',
  });
  return result.songs.filter((s) => s.title?.trim() && s.artist?.trim());
}

function getAudioUrl(pageUrl) {
  return new Promise((resolve, reject) => {
    execFile(YTDLP_PATH, ['--no-warnings', '-f', 'bestaudio/best', '-g', pageUrl], { timeout: 45000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim().split('\n')[0]);
    });
  });
}

// Finds the song on YouTube and gets a playable audio URL + a start point for the clip
async function prepareSong(song) {
  const result = await music.runYtDlp(['--flat-playlist', `ytsearch1:${song.artist} - ${song.title} official audio`]);
  const entry = result.entries?.[0];
  if (!entry?.url || (entry.duration && entry.duration < 45)) throw new Error('No usable video');

  const audioUrl = await getAudioUrl(entry.url);
  // Start around a third into the song: usually past the intro, often near the chorus
  const offset = entry.duration ? Math.max(20, Math.min(75, Math.floor(entry.duration / 3))) : 45;
  return { ...song, pageUrl: entry.url, audioUrl, offset };
}

// ── Game flow ─────────────────────────────────────────────

function playClip(session, prepared) {
  const ffmpeg = spawn(FFMPEG_PATH, [
    '-loglevel', 'error', '-reconnect', '1', '-ss', String(prepared.offset), '-t', String(CLIP_SECONDS),
    '-i', prepared.audioUrl, '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1',
  ]);
  ffmpeg.stdout.on('error', () => {});
  ffmpeg.stderr.on('data', (d) => console.error('[tebaklagu] ffmpeg:', d.toString().trim()));
  session.ffmpeg = ffmpeg;

  const resource = createAudioResource(ffmpeg.stdout, { inputType: StreamType.Raw, inlineVolume: true });
  resource.volume.setVolume(0.6);
  session.player.play(resource);
}

function scoreboard(session) {
  const ranking = [...session.scores.entries()].sort((a, b) => b[1].points - a[1].points);
  const medals = ['🥇', '🥈', '🥉'];
  return ranking.length
    ? ranking.map(([id, s], i) => `${medals[i] ?? `**${i + 1}.**`} <@${id}> — **${s.points}** poin`).join('\n')
    : 'Tidak ada yang berhasil menebak 😅';
}

function endSession(session, reason) {
  if (sessions.get(session.guildId) !== session) return;
  sessions.delete(session.guildId);
  clearTimeout(session.hintTimer);
  clearTimeout(session.roundTimer);
  session.ffmpeg?.kill('SIGKILL');
  session.player.stop(true);
  try {
    session.connection.destroy();
  } catch {
    // already gone
  }

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('🏁 Tebak Lagu selesai!')
    .setDescription(`${reason ? `${reason}\n\n` : ''}${scoreboard(session)}`)
    .setFooter({ text: 'Poin masuk ke /skor minigame bulan ini' });
  session.channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
}

// Prepare songs in order, skipping ones that can't be found or played
async function nextPrepared(session) {
  while (session.songs.length) {
    const song = session.songs.shift();
    try {
      return await prepareSong(song);
    } catch (error) {
      console.error(`[tebaklagu] skipped "${song.artist} - ${song.title}":`, error.message);
    }
  }
  return null;
}

async function startRound(session) {
  if (sessions.get(session.guildId) !== session) return;

  const prepared = await (session.prefetch ?? nextPrepared(session));
  session.prefetch = null;
  if (sessions.get(session.guildId) !== session) return;
  if (!prepared || session.round >= session.totalRounds) {
    endSession(session, prepared ? null : 'Lagu tidak cukup untuk melanjutkan.');
    return;
  }

  session.round += 1;
  session.current = {
    ...prepared,
    accepted: [prepared.title, ...prepared.aliases].map(games.normalizeAnswer).filter(Boolean),
    solved: false,
  };
  const recentSongs = recentSongsByGuild.get(session.guildId) ?? [];
  recentSongs.push(`${prepared.artist} - ${prepared.title}`);
  if (recentSongs.length > RECENT_SONG_LIMIT) recentSongs.shift();
  recentSongsByGuild.set(session.guildId, recentSongs);

  playClip(session, session.current);
  await session.channel.send(
    `🎵 **Ronde ${session.round}/${session.totalRounds}**: dengarkan di voice, lalu ketik **judul lagunya** di sini! (${ROUND_MS / 1000} detik)`,
  ).catch(() => {});

  // Prepare the next song while this round runs, so there's no long wait
  if (session.round < session.totalRounds) session.prefetch = nextPrepared(session);

  session.hintTimer = setTimeout(() => {
    if (session.current?.solved) return;
    session.channel.send({
      content: `💡 **Petunjuk:** penyanyinya **${session.current.artist}** • judul: \`${games.answerPattern(session.current.title)}\``,
      allowedMentions: { parse: [] },
    }).catch(() => {});
  }, HINT_AFTER_MS);

  session.roundTimer = setTimeout(() => finishRound(session, null), ROUND_MS);
}

async function finishRound(session, winnerMessage) {
  if (sessions.get(session.guildId) !== session || !session.current || session.current.done) return;
  session.current.done = true;
  clearTimeout(session.hintTimer);
  clearTimeout(session.roundTimer);
  session.ffmpeg?.kill('SIGKILL');
  session.player.stop(true);

  const song = `**${session.current.title}** — ${session.current.artist}`;
  if (winnerMessage) {
    const { author, member } = winnerMessage;
    games.addPoint(author, member);
    checkAchievements(winnerMessage.client, author, member);
    const entry = session.scores.get(author.id) ?? { points: 0 };
    entry.points += 1;
    session.scores.set(author.id, entry);
    await winnerMessage.react('✅').catch(() => {});
    await winnerMessage.reply({ content: `🎉 Benar! ${song} (+1 poin)`, allowedMentions: { repliedUser: false } }).catch(() => {});
  } else {
    await session.channel.send({ content: `⏰ Waktu habis! Jawabannya ${song}`, allowedMentions: { parse: [] } }).catch(() => {});
  }

  setTimeout(() => startRound(session), PAUSE_BETWEEN_ROUNDS_MS);
}

// Called for every non-bot message. Returns true if it was a guess in a running game.
async function handleSongQuizMessage(message, client) {
  const session = sessions.get(message.guildId);
  if (!session || message.channelId !== session.channel.id) return false;

  const current = session.current;
  if (current && !current.done && games.isCorrectAnswer(message.content, current.accepted)) {
    current.solved = true;
    await finishRound(session, message);
    return true;
  }
  return !isBotMentioned(message, client) && !(await isReplyToBotChat(message, client));
}

// ── Commands ──────────────────────────────────────────────

async function handleStart(interaction) {
  if (!(await require('./games').checkMinigameChannel(interaction))) return;
  const voiceChannel = interaction.member?.voice?.channel;
  if (!voiceChannel) {
    await interaction.reply({ content: 'Masuk ke voice channel dulu, lagunya diputar di sana 🎧', flags: MessageFlags.Ephemeral });
    return;
  }
  if (sessions.has(interaction.guildId)) {
    await interaction.reply({ content: 'Tebak Lagu sedang berjalan. Ikut main aja!', flags: MessageFlags.Ephemeral });
    return;
  }
  if (games.hasActiveGame(interaction.channelId)) {
    await interaction.reply({ content: 'Masih ada game lain di channel ini. Selesaikan dulu ya!', flags: MessageFlags.Ephemeral });
    return;
  }
  if (music.hasActiveSession(interaction.guildId) || getVoiceConnection(interaction.guildId)) {
    await interaction.reply({ content: 'Aku lagi muter musik. Hentikan dulu pakai `/musik stop` ya.', flags: MessageFlags.Ephemeral });
    return;
  }
  const perms = voiceChannel.permissionsFor(interaction.guild.members.me);
  if (!perms?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    await interaction.reply({ content: `Aku belum punya izin Connect & Speak di ${voiceChannel}.`, flags: MessageFlags.Ephemeral });
    return;
  }

  const genreKey = interaction.options.getString('genre') ?? 'campur';
  const totalRounds = interaction.options.getInteger('ronde') ?? DEFAULT_ROUNDS;

  // Reserve right away so two people can't start at once
  const session = {
    guildId: interaction.guildId,
    startedBy: interaction.user.id,
    channel: interaction.channel,
    round: 0,
    totalRounds,
    scores: new Map(),
    songs: [],
    current: null,
  };
  sessions.set(interaction.guildId, session);
  try {
    await interaction.deferReply();
  } catch (error) {
    sessions.delete(interaction.guildId); // interaction expired: don't leave the server locked
    throw error;
  }

  try {
    session.songs = await pickSongs(interaction.guildId, genreKey, totalRounds + 4); // a few spares in case some can't be played
  } catch (error) {
    sessions.delete(interaction.guildId);
    logApiError('tebaklagu', error);
    await interaction.editReply('Gagal menyiapkan daftar lagu, coba lagi ya 🙏');
    return;
  }

  session.connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: interaction.guildId,
    adapterCreator: interaction.guild.voiceAdapterCreator,
    selfDeaf: true,
  });
  try {
    await entersState(session.connection, VoiceConnectionStatus.Ready, 20000);
  } catch {
    sessions.delete(interaction.guildId);
    session.connection.destroy();
    await interaction.editReply('Gagal masuk ke voice, coba lagi ya.');
    return;
  }
  session.player = createAudioPlayer();
  session.connection.subscribe(session.player);
  session.player.on('error', (error) => console.error('[tebaklagu] player error:', error.message));
  session.connection.on(VoiceConnectionStatus.Disconnected, () => endSession(session, 'Bot keluar dari voice.'));

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('🎤 Tebak Lagu!')
    .setDescription(
      `Genre: **${GENRES[genreKey].label}** • **${totalRounds} ronde**\n\n`
      + `Aku putar potongan lagu ${CLIP_SECONDS} detik di ${voiceChannel}. Ketik **judulnya** di chat ini. `
      + `Yang benar duluan dapat 1 poin. Petunjuk muncul di detik ke-${HINT_AFTER_MS / 1000}.`,
    )
    .setFooter({ text: `Dimulai oleh ${getDisplayName(interaction.member, interaction.user)} • /tebaklagu stop untuk berhenti` });
  await interaction.editReply({ embeds: [embed] });

  session.prefetch = nextPrepared(session);
  setTimeout(() => startRound(session), 3000);
}

async function handleStop(interaction) {
  const session = sessions.get(interaction.guildId);
  if (!session) {
    await interaction.reply({ content: 'Tidak ada Tebak Lagu yang berjalan.', flags: MessageFlags.Ephemeral });
    return;
  }
  const canStop = interaction.user.id === session.startedBy
    || interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages);
  if (!canStop) {
    await interaction.reply({ content: 'Cuma yang memulai Tebak Lagu (atau mod) yang bisa menghentikannya.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.reply({ content: `⏹️ ${getDisplayName(interaction.member, interaction.user)} menghentikan Tebak Lagu.`, allowedMentions: { parse: [] } });
  endSession(session, null);
}

async function handleTebakLagu(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === 'mulai') return handleStart(interaction);
  if (sub === 'stop') return handleStop(interaction);
  return undefined;
}

function hasSongQuiz(guildId) {
  return sessions.has(guildId);
}

function isSongQuizChannel(channelId) {
  return [...sessions.values()].some((session) => session.channel?.id === channelId);
}

module.exports = {
  GENRE_CHOICES,
  handleTebakLagu,
  handleSongQuizMessage,
  hasSongQuiz,
  isSongQuizChannel,
  // exported for testing
  pickSongs,
  prepareSong,
};
