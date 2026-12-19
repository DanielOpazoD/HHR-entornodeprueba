const { HOSPITAL_ID } = require('../runtime/runtimeConfig');

const AI_PROVIDER_FETCH_TIMEOUT_MS = 25_000;
const ROUTING_DOC_ID = 'aiProviderRouting';

const SUPPORTED_ACTIONS = new Set(['clinical_document_import', 'cie10_search']);

// Explicit allowlist of providers eligible for contractual zero-training / DPA terms.
const SUPPORTED_PROVIDERS = ['gemini', 'openai', 'anthropic'];
const SUPPORTED_PROVIDER_SET = new Set(SUPPORTED_PROVIDERS);

const DEFAULT_PROVIDER_MODELS = {
  gemini: 'gemini-3-flash-preview',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-sonnet-4-6',
};

const normalizeProvider = value => {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SUPPORTED_PROVIDER_SET.has(normalized) ? normalized : null;
};

const resolveChatCompletionsEndpoint = (baseUrl, defaultBaseUrl) => {
  const normalized = (String(baseUrl || '').trim() || defaultBaseUrl).replace(/\/+$/, '');
  return normalized.endsWith('/chat/completions') ? normalized : `${normalized}/chat/completions`;
};

const getProviderApiKey = (provider, env) => {
  if (provider === 'gemini') return env.GEMINI_API_KEY || env.API_KEY;
  if (provider === 'openai') return env.OPENAI_API_KEY;
  if (provider === 'anthropic') return env.ANTHROPIC_API_KEY;
  return undefined;
};

const getProviderModel = (provider, env) => {
  if (provider === 'gemini') return env.GEMINI_MODEL;
  if (provider === 'openai') return env.OPENAI_MODEL;
  if (provider === 'anthropic') return env.ANTHROPIC_MODEL;
  return undefined;
};

const getProviderEndpoint = (provider, env) => {
  if (provider === 'openai') {
    return resolveChatCompletionsEndpoint(
      env.OPENAI_BASE_URL,
      'https://api.openai.com/v1/chat/completions'
    );
  }
  return undefined;
};

const listClinicalAIProviderAvailability = (env = process.env) =>
  SUPPORTED_PROVIDERS.map(provider => ({
    provider,
    configured: Boolean(String(getProviderApiKey(provider, env) || '').trim()),
    model:
      String(getProviderModel(provider, env) || '').trim() || DEFAULT_PROVIDER_MODELS[provider],
    endpoint: getProviderEndpoint(provider, env),
  }));

const parseClinicalAIRoutingConfig = raw => {
  if (!raw || typeof raw !== 'object') return null;
  const actions = raw.actions;
  if (!actions || typeof actions !== 'object') return null;

  const normalized = { actions: {} };
  for (const [action, value] of Object.entries(actions)) {
    if (!SUPPORTED_ACTIONS.has(action) || !value || typeof value !== 'object') continue;
    const provider = normalizeProvider(value.provider);
    if (!provider) continue;
    normalized.actions[action] = {
      enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
      provider,
      model: typeof value.model === 'string' && value.model.trim() ? value.model.trim() : null,
    };
  }
  return Object.keys(normalized.actions).length > 0 ? normalized : null;
};

const ROUTING_CACHE_TTL_MS = 60_000;
const routingCache = new Map();

const loadClinicalAIRoutingConfig = async (firestore, hospitalId = HOSPITAL_ID) => {
  if (!firestore) return null;
  const cacheKey = `${hospitalId}/${ROUTING_DOC_ID}`;
  const cached = routingCache.get(cacheKey);
  if (cached && cached.firestore === firestore && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  try {
    const snap = await firestore.doc(`hospitals/${hospitalId}/settings/${ROUTING_DOC_ID}`).get();
    const parsed = snap?.exists ? parseClinicalAIRoutingConfig(snap.data()) : null;
    routingCache.set(cacheKey, {
      firestore,
      value: parsed,
      expiresAt: Date.now() + ROUTING_CACHE_TTL_MS,
    });
    return parsed;
  } catch {
    return null;
  }
};

/**
 * @param {{ env?: NodeJS.ProcessEnv, action?: string, routingConfig?: { actions?: Record<string, any> } | null }} [options]
 */
const resolveClinicalAIProviderConfig = (options = {}) => {
  const { env = process.env, action, routingConfig } = options;
  const explicitProvider = normalizeProvider(env.AI_PROVIDER);
  const actionRule = action ? routingConfig?.actions?.[action] : null;

  const buildConfig = (provider, model) => {
    const apiKey = String(getProviderApiKey(provider, env) || '').trim();
    if (!apiKey) return null;
    return {
      provider,
      apiKey,
      model:
        (typeof model === 'string' && model.trim()) ||
        String(getProviderModel(provider, env) || '').trim() ||
        DEFAULT_PROVIDER_MODELS[provider],
      endpoint: getProviderEndpoint(provider, env),
    };
  };

  if (actionRule && actionRule.enabled === false) return null;

  const routedProvider = normalizeProvider(actionRule?.provider);
  if (routedProvider) return buildConfig(routedProvider, actionRule?.model);
  if (explicitProvider) return buildConfig(explicitProvider);

  for (const provider of SUPPORTED_PROVIDERS) {
    const config = buildConfig(provider);
    if (config) return config;
  }
  return null;
};

const parseOpenAIContent = value => {
  if (typeof value === 'string') return value.trim();
  if (!Array.isArray(value)) return '';
  return value
    .map(item =>
      typeof item === 'string'
        ? item
        : item && typeof item === 'object' && typeof item.text === 'string'
          ? item.text
          : ''
    )
    .join('\n')
    .trim();
};

const generateGeminiText = async ({
  config,
  systemPrompt,
  userPrompt,
  temperature = 0.2,
  maxTokens = 1200,
  timeoutMs = AI_PROVIDER_FETCH_TIMEOUT_MS,
  fetchImpl = (url, init) => fetch(url, init),
}) => {
  const modelId = encodeURIComponent(config.model);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`;
  const response = await fetchImpl(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': config.apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }],
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
      },
    }),
  });
  if (!response.ok) {
    throw new Error(`Gemini request failed (HTTP ${response.status}).`);
  }
  const payload = await response.json();
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map(part => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim();
};

const generateOpenAICompatibleText = async ({
  config,
  systemPrompt,
  userPrompt,
  temperature = 0.2,
  maxTokens = 1200,
  timeoutMs = AI_PROVIDER_FETCH_TIMEOUT_MS,
  fetchImpl = (url, init) => fetch(url, init),
}) => {
  const response = await fetchImpl(
    config.endpoint || 'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    }
  );
  if (!response.ok) {
    throw new Error(`${config.provider} request failed (HTTP ${response.status}).`);
  }
  const payload = await response.json();
  return parseOpenAIContent(payload?.choices?.[0]?.message?.content);
};

const generateAnthropicText = async ({
  config,
  systemPrompt,
  userPrompt,
  temperature = 0.2,
  maxTokens = 1200,
  timeoutMs = AI_PROVIDER_FETCH_TIMEOUT_MS,
  fetchImpl = (url, init) => fetch(url, init),
}) => {
  const response = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: config.model,
      system: systemPrompt,
      max_tokens: maxTokens,
      temperature,
      messages: [{ role: 'user', content: userPrompt }],
    }),
  });
  if (!response.ok) {
    throw new Error(`Anthropic request failed (HTTP ${response.status}).`);
  }
  const payload = await response.json();
  if (!Array.isArray(payload?.content)) return '';
  return payload.content
    .map(block => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('\n')
    .trim();
};

const generateClinicalAIText = async params => {
  if (params.config.provider === 'gemini') return generateGeminiText(params);
  if (params.config.provider === 'openai') {
    return generateOpenAICompatibleText(params);
  }
  if (params.config.provider === 'anthropic') {
    return generateAnthropicText(params);
  }
  throw new Error(`Unsupported clinical AI provider: ${String(params.config.provider)}`);
};

module.exports = {
  SUPPORTED_ACTIONS,
  SUPPORTED_PROVIDERS,
  generateClinicalAIText,
  listClinicalAIProviderAvailability,
  loadClinicalAIRoutingConfig,
  parseClinicalAIRoutingConfig,
  resolveClinicalAIProviderConfig,
};
