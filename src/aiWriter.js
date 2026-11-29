// Short messages written by Claude (welcomes, congratulations, birthdays, ...), always in the owner's
// preferred style, with a plain-text fallback so the bot never breaks if the AI is slow or down.
const { generateText, logApiError } = require('./ai');

const WRITE_TIMEOUT_MS = 15 * 1000;

// The owner's style rules for anything members read
const STYLE = `GAYA BAHASA (wajib):
- Bahasa Indonesia santai banget, kayak ngobrol sama teman di Discord. Jangan formal.
- Simpel. Kalau bisa singkat, singkat aja. Jangan berlebihan.
- JANGAN alay, lebay, atau cringe: tanpa pujian berlebihan, tanpa banyak tanda seru, maksimal 1 emoji, tanpa hashtag.
- Jangan pakai tanda kutip di awal/akhir, jangan pakai judul, jangan sebut dirimu AI.`;

const withTimeout = (promise) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('AI writer timeout')), WRITE_TIMEOUT_MS)),
]);

/**
 * Writes one short message.
 * @param {object} options
 * @param {string} options.serverName  server the message is for (only that server is mentioned)
 * @param {string} options.task        what to write, e.g. "ucapan selamat datang untuk member baru"
 * @param {object} [options.facts]     data the message may use (sent as JSON)
 * @param {string[]} [options.placeholders] tokens like "{user}" that must appear exactly once each
 *   (the bot replaces them with real mentions; the AI never writes mentions itself)
 * @param {number} [options.maxChars]
 * @param {() => string} options.fallback  plain text used if the AI fails or breaks the rules
 */
async function writeLine({ serverName, task, facts = {}, placeholders = [], maxChars = 220, fallback }) {
  const placeholderRule = placeholders.length
    ? `\n- Tulis persis ${placeholders.join(' dan ')} (lengkap dengan kurung kurawal) masing-masing satu kali, di tempat nama orangnya. Jangan tulis mention atau @ sendiri.`
    : '\n- Jangan tulis mention atau @ apa pun.';
  try {
    const text = await withTimeout(generateText({
      system: `Kamu ChatVM, bot server Discord "${serverName}".\n${STYLE}${placeholderRule}\n- Maksimal ${maxChars} karakter.\n\nTUGAS: ${task}`,
      content: JSON.stringify(facts),
      maxTokens: 2048,
      effort: 'low',
    }));
    const clean = cleanOutput(text);
    if (!clean || clean.length > maxChars * 1.5) throw new Error('AI writer: empty or too long');
    for (const p of placeholders) {
      if (clean.split(p).length !== 2) throw new Error(`AI writer: placeholder ${p} missing or repeated`);
    }
    return clean;
  } catch (error) {
    if (!/AI writer/.test(error.message)) logApiError('ai writer', error);
    return fallback();
  }
}

// Strips quotes, raw mentions, and @everyone/@here the AI might have written anyway
function cleanOutput(text) {
  return String(text ?? '')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/<@[!&]?\d+>|<#\d+>/g, '')
    .replace(/@(everyone|here)/gi, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

module.exports = { writeLine, STYLE, cleanOutput };
