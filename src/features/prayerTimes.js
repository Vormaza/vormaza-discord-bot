// Prayer times (imsak, subuh, ..., maghrib, isya) for a city on a date.
// Indonesian cities come from myQuran (Kemenag's schedule); cities abroad, or any city when myQuran is down,
// come from Aladhan (Kemenag's method for Indonesia, the local method elsewhere). Both are free, no key.
const { getWibDateKey } = require('../time');

const MYQURAN = 'https://api.myquran.com/v2/sholat';
const ALADHAN = 'https://api.aladhan.com/v1';
const JAKARTA_ID = '1301';
const TIMEOUT_MS = 12000;
const CACHE_MS = 6 * 60 * 60 * 1000;

const cityCache = new Map(); // normalized name -> { id, name } | null
const dayCache = new Map(); // `${source}:${key}:${date}` -> { at, value }

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'ChatVM Discord bot' } });
  // 400/404 mean "no such place": the caller gets the body and treats it as not found
  if (!response.ok && response.status !== 404 && response.status !== 400) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const normalize = (text) => String(text ?? '').toLowerCase().replace(/^(kota|kab\.?|kabupaten)\s+/, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

// "KOTA SURABAYA" -> "Kota Surabaya"
const titleCase = (text) => text.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bKab\b/, 'Kab');

// Best myQuran match: exact name first, a city (KOTA) before a regency (KAB.)
async function findIndonesianCity(name) {
  const key = normalize(name);
  if (!key) return null;
  const cacheKey = `${/^\s*(kab\.?|kabupaten)\s/i.test(name) ? 'kab:' : ''}${key}`;
  if (cityCache.has(cacheKey)) return cityCache.get(cacheKey);
  const json = await getJson(`${MYQURAN}/kota/cari/${encodeURIComponent(key)}`);
  const list = json.status ? json.data ?? [] : [];
  // "Kab. Bogor" asks for the regency; otherwise the city (KOTA) comes first
  const wantsRegency = /^\s*(kab\.?|kabupaten)\s/i.test(name);
  const rank = (c) => (normalize(c.lokasi) === key ? 0 : 2) + (/^KOTA /.test(c.lokasi) !== wantsRegency ? 0 : 1);
  const best = [...list].sort((a, b) => rank(a) - rank(b))[0];
  const city = best ? { id: best.id, name: titleCase(best.lokasi) } : null;
  cityCache.set(cacheKey, city);
  return city;
}

function cached(key) {
  const hit = dayCache.get(key);
  return hit && Date.now() - hit.at < CACHE_MS ? hit.value : null;
}

function remember(key, value) {
  dayCache.set(key, { at: Date.now(), value });
  if (dayCache.size > 500) dayCache.delete(dayCache.keys().next().value);
  return value;
}

async function myQuranDay(city, dateKey) {
  const key = `mq:${city.id}:${dateKey}`;
  const hit = cached(key);
  if (hit) return hit;
  const [y, m, d] = dateKey.split('-');
  const json = await getJson(`${MYQURAN}/jadwal/${city.id}/${y}/${m}/${d}`);
  const j = json.data?.jadwal;
  if (!json.status || !j) throw new Error('myQuran: no schedule');
  return remember(key, {
    location: city.name,
    date: dateKey,
    timezone: null, // Kemenag gives local time (WIB, WITA, or WIT)
    source: 'Kemenag (myQuran)',
    times: { imsak: j.imsak, subuh: j.subuh, terbit: j.terbit, dzuhur: j.dzuhur, ashar: j.ashar, maghrib: j.maghrib, isya: j.isya },
  });
}

// Whole month for one city (the Ramadan reminders read Jakarta a month at a time)
async function myQuranMonth(cityId, year, month) {
  const key = `mqm:${cityId}:${year}-${month}`;
  const hit = cached(key);
  if (hit) return hit;
  const json = await getJson(`${MYQURAN}/jadwal/${cityId}/${year}/${String(month).padStart(2, '0')}`);
  if (!json.status || !Array.isArray(json.data?.jadwal)) throw new Error('myQuran: no monthly schedule');
  return remember(key, Object.fromEntries(json.data.jadwal.map((j) => [j.date, j])));
}

const clock = (value) => String(value ?? '').match(/\d{1,2}:\d{2}/)?.[0] ?? null;

async function aladhanDay(place, dateKey, { indonesia = false } = {}) {
  const key = `al:${normalize(place)}:${indonesia}:${dateKey}`;
  const hit = cached(key);
  if (hit) return hit;
  const [y, m, d] = dateKey.split('-');
  const params = new URLSearchParams({ address: indonesia ? `${place}, Indonesia` : place });
  if (indonesia) params.set('method', '20'); // Kemenag
  const json = await getJson(`${ALADHAN}/timingsByAddress/${d}-${m}-${y}?${params}`);
  const t = json.data?.timings;
  if (json.code !== 200 || !t) return null;
  return remember(key, {
    location: place,
    date: dateKey,
    timezone: json.data.meta?.timezone ?? null,
    source: 'Aladhan',
    times: {
      imsak: clock(t.Imsak), subuh: clock(t.Fajr), terbit: clock(t.Sunrise), dzuhur: clock(t.Dhuhr),
      ashar: clock(t.Asr), maghrib: clock(t.Maghrib), isya: clock(t.Isha),
    },
  });
}

// Times for a city (default Jakarta) on a date (default today in WIB). Null when the place isn't found.
async function getPrayerTimes(place, dateKey = getWibDateKey()) {
  const name = String(place ?? '').trim() || 'Jakarta';
  let city = null;
  try {
    city = /^(jakarta|jabodetabek|dki)$/i.test(name) ? { id: JAKARTA_ID, name: 'Kota Jakarta' } : await findIndonesianCity(name);
    if (city) return await myQuranDay(city, dateKey);
  } catch (error) {
    console.error('myQuran failed, trying Aladhan:', error.message);
  }
  return aladhanDay(city ? city.name.replace(/^(Kota|Kab\.?) /, '') : name, dateKey, { indonesia: Boolean(city) });
}

// Jakarta's times for one day (Ramadan reminders), from the monthly schedule
async function getJakartaDay(dateKey) {
  const [y, m] = dateKey.split('-').map(Number);
  try {
    const month = await myQuranMonth(JAKARTA_ID, y, m);
    const j = month[dateKey];
    if (j) return { imsak: j.imsak, subuh: j.subuh, maghrib: j.maghrib, isya: j.isya };
  } catch (error) {
    console.error('myQuran (Jakarta month) failed, trying Aladhan:', error.message);
  }
  const fallback = await aladhanDay('Jakarta', dateKey, { indonesia: true });
  return fallback ? { imsak: fallback.times.imsak, subuh: fallback.times.subuh, maghrib: fallback.times.maghrib, isya: fallback.times.isya } : null;
}

// Plain text for the AI chat tool
function describe(result) {
  if (!result) return 'City not found. Ask for a different spelling or a nearby bigger city.';
  const t = result.times;
  return [
    `${result.location} — ${result.date}, local time${result.timezone ? ` (${result.timezone})` : ' (WIB/WITA/WIT of that city)'}, source: ${result.source}`,
    `Imsak ${t.imsak} · Subuh ${t.subuh} · Terbit ${t.terbit} · Dzuhur ${t.dzuhur} · Ashar ${t.ashar} · Maghrib (buka puasa) ${t.maghrib} · Isya ${t.isya}`,
  ].join('\n');
}

module.exports = { getPrayerTimes, getJakartaDay, describe, findIndonesianCity, JAKARTA_ID };
