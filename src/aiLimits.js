// Guards and monitoring for Claude usage (the API credit is meant to be used, so these stay generous):
// 1. Per person (optional, off by default): AI_USER_PER_MINUTE / AI_USER_PER_HOUR.
// 2. Budgets: AI pauses above AI_MONTHLY_BUDGET_USD (until the 1st) or AI_DAILY_BUDGET_USD (a bug guard).
// 3. Alerts to the owner by DM: spend reached AI_MONTHLY_WARN_USD, and sudden spikes (AI_SPIKE_ALERTS),
//    e.g. far more spent in the last hour or days than normal.
// Spend is estimated from each response's token usage, including Haiku's higher rate for prompts over 100K tokens.
const { loadJson, saveJson } = require('./storage');
const { getWibDateKey } = require('./time');
const {
  OWNER_ID, AI_USER_PER_MINUTE, AI_USER_PER_HOUR, AI_DAILY_BUDGET_USD, AI_MONTHLY_BUDGET_USD,
  AI_MONTHLY_WARN_USD, AI_SPIKE_ALERTS, AI_PRICE_PER_MTOK, AI_LONG_PROMPT_TOKENS, AI_LONG_PROMPT_MULTIPLIER,
} = require('./config');

const USAGE_FILE = 'ai-usage.json';
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const KEEP_HOURS = 24 * 7;
const KEEP_MONTHS = 12;

class AIBudgetError extends Error {
  constructor() {
    super('AI budget reached');
    this.name = 'AIBudgetError';
  }
}

// { date, usd, requests, alerted, month, monthUsd, monthRequests, monthAlerted, monthWarned,
//   hours: { "2026-11-29T10": usd }, history: [{ month, usd, requests }] }
let usage = loadJson(USAGE_FILE, { date: null, usd: 0, requests: 0, alerted: false });
const userCalls = new Map(); // `${guildId}:${userId}` -> [timestamps]

const alert = (key, text) => require('./features/maintenance').reportProblem(key, text);
const money = (usd) => `$${usd.toFixed(2)}`;

function rollDay() {
  const today = getWibDateKey();
  const month = today.slice(0, 7);
  if (usage.month !== month) {
    // Keep last month's total for the monthly report
    if (usage.month) {
      usage.history = [...(usage.history ?? []), { month: usage.month, usd: usage.monthUsd ?? 0, requests: usage.monthRequests ?? 0 }]
        .slice(-KEEP_MONTHS);
    }
    usage = { ...usage, month, monthUsd: 0, monthRequests: 0, monthAlerted: false, monthWarned: false };
  }
  if (usage.date !== today) usage = { ...usage, date: today, usd: 0, requests: 0, alerted: false };
}

function isOverBudget() {
  rollDay();
  return usage.usd >= AI_DAILY_BUDGET_USD || usage.monthUsd >= AI_MONTHLY_BUDGET_USD;
}

// Throws before an API call when a budget is used up
function assertBudget() {
  if (isOverBudget()) throw new AIBudgetError();
}

// Estimated cost of one response. Prompts over 100K tokens are billed at a higher Haiku rate.
function estimateCost(apiUsage) {
  const p = AI_PRICE_PER_MTOK;
  const promptTokens = (apiUsage.input_tokens ?? 0) + (apiUsage.cache_read_input_tokens ?? 0) + (apiUsage.cache_creation_input_tokens ?? 0);
  const multiplier = promptTokens > AI_LONG_PROMPT_TOKENS ? AI_LONG_PROMPT_MULTIPLIER : 1;
  return multiplier * ((apiUsage.input_tokens ?? 0) * p.input
    + (apiUsage.output_tokens ?? 0) * p.output
    + (apiUsage.cache_read_input_tokens ?? 0) * p.cacheRead
    + (apiUsage.cache_creation_input_tokens ?? 0) * p.cacheWrite) / 1e6;
}

// Spend in the last `hours` hours, from the hourly buckets
function spentInLast(hours) {
  const since = Date.now() - hours * HOUR_MS;
  return Object.entries(usage.hours ?? {})
    .filter(([key]) => Date.parse(`${key}:00:00Z`) >= since - HOUR_MS)
    .reduce((sum, [, usd]) => sum + usd, 0);
}

function checkAlerts() {
  if (usage.monthUsd >= AI_MONTHLY_WARN_USD && !usage.monthWarned) {
    usage.monthWarned = true;
    alert('ai-budget-warn', `Pemakaian Claude bulan ini sudah ${money(usage.monthUsd)} (${usage.monthRequests} permintaan), `
      + `mendekati batas ${money(AI_MONTHLY_BUDGET_USD)}. Fitur AI akan berhenti sampai tanggal 1 kalau batasnya tercapai.`);
  }
  if (usage.monthUsd >= AI_MONTHLY_BUDGET_USD && !usage.monthAlerted) {
    usage.monthAlerted = true;
    alert('ai-budget-month', `Pemakaian Claude bulan ini mencapai batas ${money(AI_MONTHLY_BUDGET_USD)} (${usage.monthRequests} permintaan). `
      + 'Fitur AI berhenti sampai tanggal 1. Naikkan AI_MONTHLY_BUDGET_USD di src/config.js kalau kreditnya masih ada.');
  }
  if (usage.usd >= AI_DAILY_BUDGET_USD && !usage.alerted) {
    usage.alerted = true;
    alert('ai-budget', `Pemakaian Claude hari ini sudah ${money(usage.usd)} (batas pengaman ${money(AI_DAILY_BUDGET_USD)}, ${usage.requests} permintaan). `
      + 'Fitur AI berhenti sampai jam 00.00 WIB. Ini tidak wajar, kemungkinan ada bug atau ada yang spam bot.');
  }
  // Sudden spikes: each window alerts at most once every few hours (maintenance cooldown)
  for (const { hours, usd } of AI_SPIKE_ALERTS) {
    const spent = spentInLast(hours);
    if (spent >= usd) {
      alert(`ai-spike-${hours}h`, `⚠️ Pemakaian Claude melonjak: ${money(spent)} dalam ${hours} jam terakhir (normalnya jauh di bawah ${money(usd)}). `
        + `Total bulan ini ${money(usage.monthUsd)}. Cek apakah ada yang spam bot atau ada fitur yang error.`);
    }
  }
}

// Adds one response's estimated cost (called by ai.js after every API call)
function recordUsage(apiUsage) {
  if (!apiUsage) return;
  rollDay();
  const usd = estimateCost(apiUsage);
  usage.usd += usd;
  usage.requests += 1;
  usage.monthUsd += usd;
  usage.monthRequests += 1;

  const hourKey = new Date().toISOString().slice(0, 13);
  usage.hours ??= {};
  usage.hours[hourKey] = (usage.hours[hourKey] ?? 0) + usd;
  const oldest = new Date(Date.now() - KEEP_HOURS * HOUR_MS).toISOString().slice(0, 13);
  for (const key of Object.keys(usage.hours)) if (key < oldest) delete usage.hours[key];

  checkAlerts();
  saveJson(USAGE_FILE, usage).catch(() => {});
}

// Per-person rate limit for AI features (off unless configured). Returns 0 if allowed, otherwise ms to wait.
function takeUserTurn(guildId, userId) {
  if (userId === OWNER_ID || (!AI_USER_PER_MINUTE && !AI_USER_PER_HOUR)) return 0;
  const key = `${guildId ?? 'dm'}:${userId}`;
  const now = Date.now();
  const calls = (userCalls.get(key) ?? []).filter((t) => now - t < HOUR_MS);
  const lastMinute = calls.filter((t) => now - t < MINUTE_MS);

  let waitMs = 0;
  if (AI_USER_PER_MINUTE && lastMinute.length >= AI_USER_PER_MINUTE) waitMs = lastMinute[0] + MINUTE_MS - now;
  else if (AI_USER_PER_HOUR && calls.length >= AI_USER_PER_HOUR) waitMs = calls[0] + HOUR_MS - now;
  if (waitMs > 0) {
    userCalls.set(key, calls);
    return waitMs;
  }
  calls.push(now);
  userCalls.set(key, calls);
  return 0;
}

// Text for a member who hit a limit
function limitMessage(waitMs) {
  if (waitMs === null) {
    rollDay();
    // Say when it comes back: the monthly cap resets on the 1st, the daily safety net at midnight
    const when = usage.monthUsd >= AI_MONTHLY_BUDGET_USD ? 'tanggal 1 bulan depan' : 'besok jam 00.00 WIB';
    return `Kuota AI bot sedang habis, fitur AI jalan lagi ${when} 🙏`;
  }
  const seconds = Math.ceil(waitMs / 1000);
  const when = seconds >= 90 ? `${Math.ceil(seconds / 60)} menit` : `${seconds} detik`;
  return `Pelan-pelan ya, kamu sudah banyak pakai fitur AI barusan. Coba lagi ${when} lagi 🙏`;
}

// One check for an AI feature triggered by a member: null = go ahead, otherwise the text to show
function checkMemberAi(guildId, userId) {
  if (isOverBudget()) return limitMessage(null);
  const waitMs = takeUserTurn(guildId, userId);
  return waitMs > 0 ? limitMessage(waitMs) : null;
}

// Spend of a finished month ("2026-11"), for the monthly report
function getMonthSpend(month) {
  rollDay();
  if (usage.month === month) return { usd: usage.monthUsd ?? 0, requests: usage.monthRequests ?? 0 };
  return (usage.history ?? []).find((h) => h.month === month) ?? null;
}

// Drop old entries so the map doesn't grow forever
setInterval(() => {
  const now = Date.now();
  for (const [key, calls] of userCalls) {
    if (!calls.some((t) => now - t < HOUR_MS)) userCalls.delete(key);
  }
}, 10 * MINUTE_MS).unref();

module.exports = {
  AIBudgetError, assertBudget, recordUsage, takeUserTurn, checkMemberAi, isOverBudget, estimateCost, getMonthSpend, limitMessage,
  getTodayUsage: () => (rollDay(), { ...usage }),
};
