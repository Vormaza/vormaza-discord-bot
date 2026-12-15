// Special days for the bot's status: national holidays (from the holiday calendar, so moving dates like
// Lebaran and Imlek are right), Indonesian national days, and international days like Father's Day.
// On the day, the status says "Happy Father's Day!" and so on. Status only: no messages are posted.
const { getWibParts } = require('../time');

// [month, day, status]
const FIXED_DAYS = [
  [1, 1, '🎉 Happy New Year! Selamat Tahun Baru'],
  [2, 14, "💝 Happy Valentine's Day!"],
  [3, 8, "👩 Happy International Women's Day!"],
  [3, 20, '😊 Happy International Day of Happiness!'],
  [3, 30, '🎬 Selamat Hari Film Nasional!'],
  [4, 1, '🤡 April Mop! Hati-hati dikerjain hari ini'],
  [4, 21, '🌸 Selamat Hari Kartini!'],
  [4, 22, '🌍 Happy Earth Day!'],
  [5, 1, '💪 Selamat Hari Buruh!'],
  [5, 2, '📚 Selamat Hari Pendidikan Nasional!'],
  [5, 4, '✨ May the 4th be with you!'],
  [5, 20, '🇮🇩 Selamat Hari Kebangkitan Nasional!'],
  [6, 1, '🇮🇩 Selamat Hari Lahir Pancasila!'],
  [6, 21, '🎵 Happy World Music Day!'],
  [7, 23, '🧒 Selamat Hari Anak Nasional!'],
  [7, 30, '🤝 Happy International Friendship Day!'],
  [8, 17, '🇮🇩 Dirgahayu Republik Indonesia! Merdeka!'],
  [8, 29, "🎮 Happy Gamers' Day!"],
  [9, 9, '🏅 Selamat Hari Olahraga Nasional!'],
  [10, 1, '🇮🇩 Selamat Hari Kesaktian Pancasila'],
  [10, 2, '👕 Selamat Hari Batik Nasional!'],
  [10, 10, '🧠 Hari Kesehatan Mental Sedunia, jaga diri ya!'],
  [10, 28, '✊ Selamat Hari Sumpah Pemuda!'],
  [10, 31, '🎃 Happy Halloween!'],
  [11, 10, '🎖️ Selamat Hari Pahlawan!'],
  [11, 12, '👨 Selamat Hari Ayah Nasional!'],
  [11, 25, '🍎 Selamat Hari Guru Nasional!'],
  [12, 22, '💐 Selamat Hari Ibu!'],
  [12, 24, '🎄 Selamat malam Natal!'],
  [12, 25, '🎄 Merry Christmas! Selamat Hari Natal'],
  [12, 31, '🎆 Malam Tahun Baru! Sampai jumpa tahun depan'],
];

// [month, weekday (0 = Sunday), nth, status]
const WEEKDAY_DAYS = [
  [5, 0, 2, "💐 Happy Mother's Day!"],
  [6, 0, 3, "👨 Happy Father's Day!"],
];

// Holidays from the calendar: nicer wording for the big ones, a plain greeting for the rest
const HOLIDAY_STATUS = [
  [/idul fitri/i, '🕌 Selamat Idul Fitri! Mohon maaf lahir & batin 🙏'],
  [/idul adha/i, '🐐 Selamat Hari Raya Idul Adha!'],
  [/imlek/i, '🧧 Gong Xi Fa Cai! Selamat Tahun Baru Imlek'],
  [/nyepi/i, '🙏 Selamat Hari Raya Nyepi'],
  [/waisak/i, '🪷 Selamat Hari Raya Waisak'],
  [/tahun baru islam/i, '🌙 Selamat Tahun Baru Islam'],
  [/maulid/i, '🌙 Selamat memperingati Maulid Nabi'],
  [/isra mi'?kraj/i, '🌙 Selamat memperingati Isra Mikraj'],
  [/paskah/i, '🐣 Selamat Hari Paskah'],
  [/^1 ramadan/i, '🌙 Marhaban ya Ramadan! Selamat berpuasa'],
  [/wafat/i, '✝️ Memperingati Wafat Isa Almasih'],
  [/kenaikan/i, '✝️ Memperingati Kenaikan Isa Almasih'],
];
// Calendar holidays that FIXED_DAYS already greets with its own wording
const SAME_AS_FIXED = /natal|^hari tahun baru$|kemerdekaan|proklamasi|pancasila|buruh/i;

function nthWeekday(year, month, weekday, nth) {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((weekday - first + 7) % 7) + (nth - 1) * 7;
}

// Programmers' Day: the 256th day of the year
function isProgrammersDay({ year, month, day }) {
  const dayOfYear = Math.round((Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 1)) / 86400000) + 1;
  return dayOfYear === 256;
}

// Status lines for today (WIB). holidays: the calendar's events ({ dateKey, name }).
function todaysGreetings(holidays = [], timestamp = Date.now()) {
  const parts = getWibParts(timestamp);
  const { year, month, day } = parts;
  const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const lines = [];

  for (const holiday of holidays.filter((h) => h.dateKey === dateKey)) {
    const known = HOLIDAY_STATUS.find(([pattern]) => pattern.test(holiday.name));
    // Fixed national days (Natal, 17 Agustus, ...) get their wording from FIXED_DAYS below
    if (known) lines.push(known[1]);
    else if (!SAME_AS_FIXED.test(holiday.name)) lines.push(`📅 Hari ini: ${holiday.name}`);
  }
  for (const [m, d, text] of FIXED_DAYS) if (m === month && d === day) lines.push(text);
  for (const [m, weekday, nth, text] of WEEKDAY_DAYS) {
    if (m === month && nthWeekday(year, m, weekday, nth) === day) lines.push(text);
  }
  if (isProgrammersDay(parts)) lines.push("💻 Happy Programmers' Day!");
  return [...new Set(lines)];
}

module.exports = { todaysGreetings, nthWeekday, FIXED_DAYS };
