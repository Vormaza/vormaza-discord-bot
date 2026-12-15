// Conversation starter: when #general has been quiet for a while (daytime only),
// the bot asks one light, AI-written question to get people talking again.
// At most a few per day, and never twice in a row if nobody answered.
const { createGuildStore } = require('../storage');
const { generateJson, logApiError } = require('../ai');
const { getSetting, getGuildChannel, allGuildIds } = require('../guildSettings');
const { getWibParts, getWibDateKey, HOUR_MS, MINUTE_MS } = require('../time');

const QUIET_AFTER_MS = 3 * HOUR_MS;
const MIN_GAP_MS = 4 * HOUR_MS; // between two starters
const MAX_PER_DAY = 2;
const ACTIVE_HOURS_WIB = [10, 22]; // only between 10:00 and 22:00
const TICK_MS = 10 * MINUTE_MS;
const REMEMBER_QUESTIONS = 40;

const prompt = (serverName) => `Kamu ChatVM, bot server Discord Indonesia "${serverName}". Channel umum lagi sepi.
Tulis SATU pertanyaan ringan untuk memancing obrolan: seputar game, kebiasaan gaming, anime/film, makanan, atau kehidupan sehari-hari.
- Bahasa Indonesia santai, maksimal 2 kalimat, boleh 1 emoji.
- Harus gampang dijawab siapa saja (bukan trivia), tidak sensitif (politik, agama, SARA), tidak cringe.
- Jangan mirip pertanyaan di daftar "sudah_pernah".
- Sesuaikan dengan "tanggal" dan "jam_wib". Sebut puasa, sahur, atau buka puasa HANYA kalau "bulan_ramadan" true.`;

const SCHEMA = {
  type: 'object',
  properties: { question: { type: 'string' } },
  required: ['question'],
  additionalProperties: false,
};

// Per server: questions asked in one server are never reused or mentioned in another
// After a failed attempt, wait before trying again (no AI call every 10 minutes while something is broken)
const FAILURE_BACKOFF_MS = 60 * 60 * 1000;
const backoffUntil = new Map(); // guildId -> timestamp
const store = createGuildStore('chat-starter.json', () => ({ date: null, countToday: 0, lastPostedAt: 0, questions: [] }));
const lastHumanMessageAt = new Map(); // guildId -> timestamp (missing = read from the channel on the first tick)

function save(guildId) {
  return store.save(guildId).catch((error) => console.error('Error saving chat starter:', error.message));
}

// Called for every human message (index.js)
function noteMessage(message) {
  if (!message.guildId || message.author.bot) return;
  if (message.channelId === getSetting(message.guildId, 'generalChannelId')) {
    lastHumanMessageAt.set(message.guildId, message.createdTimestamp);
  }
}

async function checkQuiet(client) {
  const { hour } = getWibParts();
  if (hour < ACTIVE_HOURS_WIB[0] || hour >= ACTIVE_HOURS_WIB[1]) return;
  for (const guildId of allGuildIds(client)) await checkGuild(client, guildId).catch(console.error);
}

async function checkGuild(client, guildId) {
  const now = Date.now();
  const { hour } = getWibParts(now);
  const state = store.get(guildId);

  const today = getWibDateKey(now);
  if (state.date !== today) {
    state.date = today;
    state.countToday = 0;
  }
  if (state.countToday >= MAX_PER_DAY || now - state.lastPostedAt < MIN_GAP_MS) return;
  if ((backoffUntil.get(guildId) ?? 0) > now) return;

  const channel = getGuildChannel(client, guildId, 'generalChannelId');
  if (!channel) return;

  if (!lastHumanMessageAt.has(guildId)) {
    const recent = await channel.messages.fetch({ limit: 20 }).catch(() => null);
    const lastHuman = recent && [...recent.values()].find((m) => !m.author.bot);
    lastHumanMessageAt.set(guildId, lastHuman?.createdTimestamp ?? 0);
  }
  const lastHumanAt = lastHumanMessageAt.get(guildId);
  if (now - lastHumanAt < QUIET_AFTER_MS) return;
  // Nobody answered the previous starter yet: don't keep talking to an empty room
  if (state.lastPostedAt > lastHumanAt) return;

  let question;
  try {
    ({ question } = await generateJson({
      system: prompt(channel.guild.name),
      content: JSON.stringify({
        tanggal: getWibDateKey(),
        jam_wib: hour,
        bulan_ramadan: require('./ramadan').isRamadanToday(),
        sudah_pernah: state.questions.slice(-REMEMBER_QUESTIONS),
      }),
      schema: SCHEMA,
      maxTokens: 2048,
      effort: 'low',
    }));
  } catch (error) {
    logApiError('chat starter', error);
    backoffUntil.set(guildId, now + FAILURE_BACKOFF_MS);
    return;
  }
  question = question?.trim().slice(0, 300);
  if (!question) {
    backoffUntil.set(guildId, now + FAILURE_BACKOFF_MS);
    return;
  }

  try {
    await channel.send({ content: `💬 ${question}`, allowedMentions: { parse: [] } });
  } catch (error) {
    console.error('Error posting chat starter:', error.message);
    backoffUntil.set(guildId, now + FAILURE_BACKOFF_MS); // e.g. no permission: don't ask Claude again every 10 minutes
    return;
  }
  state.countToday += 1;
  state.lastPostedAt = now;
  state.questions = [...state.questions, question].slice(-REMEMBER_QUESTIONS);
  await save(guildId);
  console.log(`💬 Chat starter posted (${guildId}): ${question}`);
}

function startChatStarter(client) {
  setInterval(() => checkQuiet(client).catch(console.error), TICK_MS);
}

module.exports = { startChatStarter, noteMessage, checkQuiet };
