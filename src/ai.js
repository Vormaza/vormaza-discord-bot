// Claude API wrapper
const Anthropic = require('@anthropic-ai/sdk');
const { AI_MODEL, AI_TIMEOUT_MS } = require('./config');
const { assertBudget, recordUsage, AIBudgetError } = require('./aiLimits');

// Reads ANTHROPIC_API_KEY from the environment (.env)
const anthropic = new Anthropic({ timeout: AI_TIMEOUT_MS, maxRetries: 1 });

// Tool calls Claude may make in one round of a reply (the rest are refused)
const MAX_TOOL_CALLS_PER_ROUND = 5;

class AIRefusalError extends Error {
  constructor() {
    super('Claude declined to answer');
    this.name = 'AIRefusalError';
  }
}

function extractText(response) {
  return response.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
}

// Text of a response. If it hit the token ceiling (rare: the ceilings are generous), cut it back to the
// last complete sentence so nothing is ever posted half-finished.
function finishText(response) {
  const text = extractText(response);
  if (response.stop_reason !== 'max_tokens') return text;
  const end = Math.max(...['. ', '! ', '? ', '.\n', '!\n', '?\n', '\n\n'].map((m) => text.lastIndexOf(m)));
  if (end > text.length * 0.3) return text.slice(0, end + 1).trim();
  throw new Error('Claude response was cut off (max_tokens)');
}

async function createMessage({ system, content, maxTokens, effort, format, cacheSystem }) {
  const outputConfig = { effort };
  if (format) outputConfig.format = format;

  assertBudget();
  const response = await anthropic.messages.create({
    model: AI_MODEL,
    max_tokens: maxTokens,
    // A long system prompt that rarely changes can be cached: cheaper and faster replies
    system: cacheSystem
      ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }]
      : system,
    output_config: outputConfig,
    messages: [{ role: 'user', content }],
  });
  recordUsage(response.usage);

  if (response.stop_reason === 'refusal') throw new AIRefusalError();
  return response;
}

// Free-form text reply. `content` is a string or an array of content blocks (text/images).
// The default ceiling is generous; you only pay for what is actually written.
async function generateText({ system, content, maxTokens = 4096, effort = 'low', cacheSystem = false }) {
  const response = await createMessage({ system, content, maxTokens, effort, cacheSystem });
  return finishText(response);
}

// Reply that is guaranteed to match a JSON schema (structured outputs)
async function generateJson({ system, content, schema, maxTokens = 2048, effort = 'medium' }) {
  const response = await createMessage({
    system,
    content,
    maxTokens,
    effort,
    format: { type: 'json_schema', schema },
  });

  if (response.stop_reason === 'max_tokens') {
    throw new Error('Claude response was cut off (max_tokens)');
  }
  return JSON.parse(extractText(response));
}

// Text reply where Claude may call tools first (e.g. look up a game price), up to `maxRounds` times.
// runTool(name, input) returns a string (or throws; the error text is passed back to Claude).
async function generateWithTools({
  system, content, tools, runTool, onToolUse, maxTokens = 8192, effort = 'low', cacheSystem = false, maxRounds = 3,
}) {
  const messages = [{ role: 'user', content }];
  const systemBlocks = cacheSystem ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : system;

  for (let round = 0; ; round++) {
    assertBudget();
    const response = await anthropic.messages.create({
      model: AI_MODEL,
      max_tokens: maxTokens,
      system: systemBlocks,
      output_config: { effort },
      tools,
      // Last round: answer with what it has instead of calling more tools
      ...(round >= maxRounds && { tool_choice: { type: 'none' } }),
      messages,
    });
    recordUsage(response.usage);

    if (response.stop_reason === 'refusal') throw new AIRefusalError();
    if (response.stop_reason !== 'tool_use') return finishText(response);

    messages.push({ role: 'assistant', content: response.content });
    const calls = response.content.filter((block) => block.type === 'tool_use');
    onToolUse?.(calls.map((call) => call.name));
    // One at a time, at most MAX_TOOL_CALLS_PER_ROUND: "check the price of these 40 games" must not fan out into
    // hundreds of AI calls and store requests (and get the server's IP rate-limited)
    const results = [];
    for (const [i, call] of calls.entries()) {
      if (i >= MAX_TOOL_CALLS_PER_ROUND) {
        results.push({
          type: 'tool_result',
          tool_use_id: call.id,
          content: `Skipped: at most ${MAX_TOOL_CALLS_PER_ROUND} lookups per reply. Answer with what you have and say the rest can be asked separately.`,
          is_error: true,
        });
        continue;
      }
      try {
        results.push({ type: 'tool_result', tool_use_id: call.id, content: String(await runTool(call.name, call.input ?? {})) });
      } catch (error) {
        results.push({ type: 'tool_result', tool_use_id: call.id, content: `Error: ${error.message}`, is_error: true });
      }
    }
    messages.push({ role: 'user', content: results });
  }
}

// Problems the owner should hear about (DM), not just the log
function alertOwner(key, text) {
  require('./features/maintenance').reportProblem(key, text);
}

function logApiError(context, error) {
  if (error instanceof AIBudgetError) {
    console.warn(`[${context}] skipped: AI budget reached`);
    return;
  }
  const billing = error instanceof Anthropic.APIError && /credit|billing|balance/i.test(error.message);
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    alertOwner('claude-auth', 'API key Claude ditolak (`ANTHROPIC_API_KEY` tidak valid atau dicabut). Semua fitur AI berhenti sampai key di server diganti.');
  } else if (billing) {
    alertOwner('claude-billing', `Claude API menolak karena masalah kredit/billing: \`${error.message.slice(0, 200)}\`. Cek saldo di Claude Console.`);
  }

  if (error instanceof Anthropic.AuthenticationError) {
    console.error(`[${context}] Claude API Error: ANTHROPIC_API_KEY tidak valid`);
  } else if (error instanceof Anthropic.RateLimitError) {
    console.error(`[${context}] Claude API Error: rate limit, coba lagi nanti`);
  } else if (error instanceof Anthropic.APIError) {
    console.error(`[${context}] Claude API Error ${error.status}:`, error.message);
  } else {
    console.error(`[${context}] Error:`, error.message);
  }
}

module.exports = { generateText, generateJson, generateWithTools, logApiError, AIRefusalError, AIBudgetError };
