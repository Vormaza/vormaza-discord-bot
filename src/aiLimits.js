// Guards on Claude usage, so nobody can burn through the API credit:
// 1. Per person: at most AI_USER_PER_MINUTE / AI_USER_PER_HOUR AI requests (the owner is exempt).
// 2. Budgets: estimated spend per month (AI_MONTHLY_BUDGET_USD, most of the monthly credit) and a
//    generous per-day safety net (AI_DAILY_BUDGET_USD). Above either, AI pauses until the next
//    day/month and the owner gets a DM. Spend is estimated from each response's token usage.
const { loadJson, saveJson } = require('./storage');
const { getWibDateKey } = require('./time');
const {
  OWNER_ID, AI_USER_PER_MINUTE, AI_USER_PER_HOUR, AI_DAILY_BUDGET_USD, AI_MONTHLY_BUDGET_USD, AI_PRICE_PER_MTOK,
} = require('./config');

const USAGE_FILE = 'ai-usage.json';
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

class AIBudgetError extends Error {
  constructor() {
    super('AI budget reached');
    this.name = 'AIBudgetError';
  }
}

// { date: "2026-11-29", usd: 0.0123, requests: 42, alerted: false }
let usage = loadJson(USAGE_FILE, { date: null, usd: 0, requests: 0, alerted: false });
const userCalls = new Map(); // `${guildId}:${userId}` -> [timestamps]

function rollDay() {
  const today = getWibDateKey();
  const month = today.slice(0, 7);
  if (usage.month !== month) usage = { ...usage, month, monthUsd: 0, monthRequests: 0, monthAlerted: false };
  if (usage.date !== today) usage = { ...usage, date: today, usd: 0, requests: 0, alerted: false };
}

function isOverBudget() {
  rollDay();
  return usage.usd >= AI_DAILY_BUDGET_USD || usage.monthUsd >= AI_MONTHLY_BUDGET_USD;
}

// Throws before an API call when today's budget is used up
function assertBudget() {
  if (isOverBudget()) throw new AIBudgetError();
}

// Adds one response's estimated cost (called by ai.js after every API call)
function recordUsage(apiUsage) {
  if (!apiUsage) return;
  rollDay();
  const p = AI_PRICE_PER_MTOK;
  const usd = ((apiUsage.input_tokens ?? 0) * p.input
    + (apiUsage.output_tokens ?? 0) * p.output
    + (apiUsage.cache_read_input_tokens ?? 0) * p.cacheRead
    + (apiUsage.cache_creation_input_tokens ?? 0) * p.cacheWrite) / 1e6;
  usage.usd += usd;
  usage.requests += 1;
  usage.monthUsd += usd;
  usage.monthRequests += 1;

  if (usage.monthUsd >= AI_MONTHLY_BUDGET_USD && !usage.monthAlerted) {
    usage.monthAlerted = true;
    require('./features/maintenance').reportProblem(
      'ai-budget-month',
      `Pemakaian Claude bulan ini sudah mencapai batas bulanan (~$${usage.monthUsd.toFixed(2)} dari $${AI_MONTHLY_BUDGET_USD}, ${usage.monthRequests} permintaan). `
      + 'Fitur AI berhenti sampai tanggal 1. Naikkan AI_MONTHLY_BUDGET_USD di src/config.js kalau kreditnya masih ada.',
    );
  }
  if (usage.usd >= AI_DAILY_BUDGET_USD && !usage.alerted) {
    usage.alerted = true;
    require('./features/maintenance').reportProblem(
      'ai-budget',
      `Pemakaian Claude hari ini sudah mencapai batas harian (~$${usage.usd.toFixed(2)} dari $${AI_DAILY_BUDGET_USD}, ${usage.requests} permintaan). `
      + 'Fitur AI berhenti sampai jam 00.00 WIB. Kalau ini tidak wajar, mungkin ada yang spam bot.',
    );
  }
  saveJson(USAGE_FILE, usage).catch(() => {});
}

// Per-person rate limit for AI features. Returns 0 if allowed (and counts the call),
// otherwise how many ms to wait.
function takeUserTurn(guildId, userId) {
  // No per-person limits configured (the default): everyone may use AI freely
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
  if (waitMs === null) return 'Kuota AI bot sedang habis, coba lagi nanti ya 🙏';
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

// Drop old entries so the map doesn't grow forever
setInterval(() => {
  const now = Date.now();
  for (const [key, calls] of userCalls) {
    if (!calls.some((t) => now - t < HOUR_MS)) userCalls.delete(key);
  }
}, 10 * MINUTE_MS).unref();

module.exports = {
  AIBudgetError, assertBudget, recordUsage, takeUserTurn, checkMemberAi, isOverBudget,
  getTodayUsage: () => (rollDay(), { ...usage }),
};
