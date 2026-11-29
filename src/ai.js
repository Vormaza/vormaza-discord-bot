// Claude API wrapper
const Anthropic = require('@anthropic-ai/sdk');
const { AI_MODEL, AI_TIMEOUT_MS } = require('./config');

// Reads ANTHROPIC_API_KEY from the environment (.env)
const anthropic = new Anthropic({ timeout: AI_TIMEOUT_MS, maxRetries: 1 });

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

async function createMessage({ system, content, maxTokens, effort, format, cacheSystem }) {
  const outputConfig = { effort };
  if (format) outputConfig.format = format;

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

  if (response.stop_reason === 'refusal') throw new AIRefusalError();
  return response;
}

// Free-form text reply. `content` is a string or an array of content blocks (text/images).
async function generateText({ system, content, maxTokens = 1024, effort = 'low', cacheSystem = false }) {
  const response = await createMessage({ system, content, maxTokens, effort, cacheSystem });
  return extractText(response);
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

// Problems the owner should hear about (DM), not just the log
function alertOwner(key, text) {
  require('./features/maintenance').reportProblem(key, text);
}

function logApiError(context, error) {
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

module.exports = { generateText, generateJson, logApiError, AIRefusalError };
