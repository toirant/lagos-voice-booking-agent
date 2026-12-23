// OpenAI-compatible chat client. Plain fetch, no dependencies.
// Primary: Groq (free tier, fast; Gemini replies measured 4-10s Dec 23).
// Fallback: Gemini (free tier), one attempt
// if the primary fails (network error, timeout, or non-2xx).

export const PROVIDERS = [
  {
    name: 'groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
    keyEnv: 'GROQ_API_KEY',
  },
  {
    name: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    model: 'gemini-3.5-flash-lite',
    keyEnv: 'GEMINI_API_KEY',
  },
];

export class LlmError extends Error {}

// Providers that actually have a key set, in priority order.
export function configuredProviders(env = process.env) {
  return PROVIDERS.filter(p => env[p.keyEnv]).map(p => ({ ...p, apiKey: env[p.keyEnv] }));
}

function stripExtraContent(value) {
  if (Array.isArray(value)) return value.map(stripExtraContent);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).filter(([k]) => k !== 'extra_content')
        .map(([k, v]) => [k, stripExtraContent(v)]));
  }
  return value;
}

async function callProvider(provider, { messages, tools }, { fetchImpl, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(provider.baseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36', // Groq Cloudflare 403s default fetch UA (verified Dec 23)
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify({
        model: provider.model,
        // Gemini adds extra_content (thought signatures, also nested in
        // tool_calls) that Groq rejects; strip recursively for Groq.
        messages: provider.name === 'groq' ? stripExtraContent(messages) : messages,
        ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new LlmError(`${provider.name} returned HTTP ${res.status}: ${detail.slice(0, 200)}`);
    }
    const data = await res.json();
    const message = data?.choices?.[0]?.message;
    if (!message) throw new LlmError(`${provider.name} returned no message`);
    return { message, provider: provider.name, model: provider.model };
  } catch (err) {
    if (err.name === 'AbortError') throw new LlmError(`${provider.name} timed out after ${timeoutMs}ms`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// One chat completion. Tries the primary provider; on failure makes ONE
// fallback attempt with the next configured provider.
export async function chatCompletion({ messages, tools }, opts = {}) {
  const { env = process.env, fetchImpl = fetch, timeoutMs = 20000 } = opts;
  const providers = configuredProviders(env);
  if (!providers.length) {
    throw new LlmError(
      'No LLM API key set. Set GEMINI_API_KEY (primary, free from Google AI Studio) ' +
      'and/or GROQ_API_KEY (fallback, free from Groq Console) in the environment.'
    );
  }
  let lastError;
  for (const provider of providers.slice(0, 2)) {
    try {
      return await callProvider(provider, { messages, tools }, { fetchImpl, timeoutMs });
    } catch (err) {
      lastError = err;
    }
  }
  throw new LlmError(`All LLM providers failed. Last error: ${lastError.message}`);
}
