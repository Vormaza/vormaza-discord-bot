// Times in everyday language ("besok jam 7 malam", "nanti malem", "sabtu depan jam 8", "in 2 hours").
// Simple formats ("30m", "2j", "20:00") are read without AI; anything else is turned into a WIB
// date-time by Claude. Returns a timestamp, or null if it isn't a time.
const { generateJson, logApiError } = require('./ai');
const { getWibParts } = require('./time');

const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

const PROMPT = `Ubah ekspresi waktu (bahasa Indonesia santai atau Inggris) menjadi tanggal dan jam di zona WIB (UTC+7).
- Hasilkan waktu di MASA DEPAN relatif terhadap "sekarang".
- "pagi" ≈ 08:00, "siang" ≈ 12:00, "sore" ≈ 16:00, "malam"/"malem" ≈ 19:00, "nanti malam" = hari ini 19:00 (atau besok kalau sudah lewat).
- Kalau hanya tanggal/hari tanpa jam, pakai 09:00.
- Kalau teksnya bukan waktu sama sekali, iso = null.
- iso format: YYYY-MM-DDTHH:mm (waktu WIB, tanpa zona).`;

const SCHEMA = {
  type: 'object',
  properties: { iso: { type: ['string', 'null'] } },
  required: ['iso'],
  additionalProperties: false,
};

// Simple formats first (no AI); "now" can be passed for testing
function parseSimple(text, now) {
  return require('./features/reminders').parseWhen(text, now);
}

async function parseWhenSmart(text, now = Date.now()) {
  const input = String(text ?? '').trim().slice(0, 100);
  if (!input) return null;
  const simple = parseSimple(input, now);
  if (simple) return simple;

  const p = getWibParts(now);
  const pad = (n) => String(n).padStart(2, '0');
  const weekday = DAY_NAMES[new Date(now + 7 * 3600 * 1000).getUTCDay()];
  try {
    const { iso } = await generateJson({
      system: PROMPT,
      content: `Sekarang: ${weekday}, ${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)} WIB\nTeks: ${input}`,
      schema: SCHEMA,
      maxTokens: 2048,
      effort: 'low',
    });
    if (!iso || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(iso)) return null;
    const at = Date.parse(`${iso}:00+07:00`);
    return Number.isNaN(at) ? null : at;
  } catch (error) {
    logApiError('time parse', error);
    return null;
  }
}

// True if the text needs the AI (so a command can defer its reply first)
function needsAi(text, now = Date.now()) {
  return !parseSimple(String(text ?? '').trim(), now);
}

module.exports = { parseWhenSmart, needsAi };
