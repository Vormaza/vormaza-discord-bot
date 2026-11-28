// Time helpers for Indonesian time (WIB, Asia/Jakarta, UTC+7, no daylight saving)
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// Calendar parts of a moment, as seen in WIB
function getWibParts(timestamp = Date.now()) {
  const d = new Date(timestamp + WIB_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

// UTC timestamp of a WIB date/time
function wibToTimestamp(year, month, day, hour = 0, minute = 0) {
  return Date.UTC(year, month - 1, day, hour, minute) - WIB_OFFSET_MS;
}

// "2026-11-28"
function getWibDateKey(timestamp = Date.now()) {
  return new Date(timestamp + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

function isValidDate(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

// True if a yearly date (birthday, join date) falls on the given WIB day.
// Feb 29 is celebrated on Feb 28 in non-leap years.
function isSameYearlyDate(month, day, today) {
  if (month === today.month && day === today.day) return true;
  return month === 2 && day === 29 && !isLeapYear(today.year) && today.month === 2 && today.day === 28;
}

const DURATION_UNITS_MS = {
  hari: DAY_MS, d: DAY_MS,
  jam: HOUR_MS, j: HOUR_MS, h: HOUR_MS,
  menit: MINUTE_MS, mnt: MINUTE_MS, m: MINUTE_MS,
};

// "30m", "2j", "1j30m", "1h30m", "3 hari", "3d" -> milliseconds (or null)
// d/hari = days, j/jam/h = hours, m/menit = minutes
function parseDuration(input) {
  const text = input.trim().toLowerCase();
  // Longer unit names first so "menit" isn't read as "m"
  const tokens = [...text.matchAll(/(\d+)\s*(hari|menit|mnt|jam|d|j|h|m)/g)];
  const consumed = tokens.map((t) => t[0]).join('').replace(/\s/g, '');
  if (!tokens.length || consumed !== text.replace(/\s/g, '')) return null;

  const total = tokens.reduce((sum, [, amount, unit]) => sum + Number(amount) * DURATION_UNITS_MS[unit], 0);
  return total > 0 ? total : null;
}

// Discord renders these in each viewer's own timezone. Styles: F = full, R = relative ("in 2 hours")
function discordTime(timestamp, style = 'F') {
  return `<t:${Math.floor(timestamp / 1000)}:${style}>`;
}

const MONTH_NAMES = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

// "2026-11" -> "November 2026"
function formatMonthKey(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

module.exports = {
  MONTH_NAMES,
  formatMonthKey,
  WIB_OFFSET_MS,
  MINUTE_MS,
  HOUR_MS,
  DAY_MS,
  getWibParts,
  wibToTimestamp,
  getWibDateKey,
  isValidDate,
  isLeapYear,
  isSameYearlyDate,
  parseDuration,
  discordTime,
};
