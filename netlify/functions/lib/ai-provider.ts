export type ClinicalAIProvider = 'gemini' | 'openai' | 'anthropic' | 'deepseek';

export interface ClinicalAIProviderConfig {
  provider: ClinicalAIProvider;
  apiKey: string;
  model: string;
  endpoint?: string;
}

export interface GenerateClinicalAITextParams {
  config: ClinicalAIProviderConfig;
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
}

const DEFAULT_PROVIDER_MODELS: Record<ClinicalAIProvider, string> = {
  gemini: 'gemini-3-flash-preview',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-sonnet-4-6',
  deepseek: 'deepseek-chat',
};

const AI_PROVIDER_FETCH_TIMEOUT_MS = 25_000;

const normalizeProvider = (value: string | undefined): ClinicalAIProvider | null => {
  const normalized = value?.trim().toLowerCase();
  if (
    normalized === 'gemini' ||
    normalized === 'openai' ||
    normalized === 'anthropic' ||
    normalized === 'deepseek'
  ) {
    return normalized;
  }
  return null;
};

interface ResolveClinicalAIProviderConfigOptions {
  env?: NodeJS.ProcessEnv;
}

const resolveEnv = (
  input?: NodeJS.ProcessEnv | ResolveClinicalAIProviderConfigOptions
): NodeJS.ProcessEnv => {
  if (!input) return process.env;
  const maybeOptions = input as ResolveClinicalAIProviderConfigOptions;
  if (typeof maybeOptions.env === 'object' && maybeOptions.env !== null) {
    return maybeOptions.env;
  }
  return input as NodeJS.ProcessEnv;
};

const resolveChatCompletionsEndpoint = (baseUrl: string | undefined, defaultBaseUrl: string) => {
  const normalized = (baseUrl?.trim() || defaultBaseUrl).replace(/\/+$/, '');
  return normalized.endsWith('/chat/completions') ? normalized : `${normalized}/chat/completions`;
};

const getProviderApiKey = (provider: ClinicalAIProvider, env: NodeJS.ProcessEnv) => {
  if (provider === 'gemini') return env.GEMINI_API_KEY || env.API_KEY;
  if (provider === 'openai') return env.OPENAI_API_KEY;
  if (provider === 'anthropic') return env.ANTHROPIC_API_KEY;
  return env.DEEPSEEK_API_KEY;
};

const getProviderModel = (provider: ClinicalAIProvider, env: NodeJS.ProcessEnv) => {
  if (provider === 'gemini') return env.GEMINI_MODEL;
  if (provider === 'openai') return env.OPENAI_MODEL;
  if (provider === 'anthropic') return env.ANTHROPIC_MODEL;
  return env.DEEPSEEK_MODEL;
};

const getProviderEndpoint = (
  provider: ClinicalAIProvider,
  env: NodeJS.ProcessEnv
): string | undefined => {
  if (provider === 'openai') {
    return resolveChatCompletionsEndpoint(
      env.OPENAI_BASE_URL,
      'https://api.openai.com/v1/chat/completions'
    );
  }
  if (provider === 'deepseek') {
    return resolveChatCompletionsEndpoint(env.DEEPSEEK_BASE_URL, 'https://api.deepseek.com');
  }
  return undefined;
};

export const resolveClinicalAIProviderConfig = (
  input?: NodeJS.ProcessEnv | ResolveClinicalAIProviderConfigOptions
): ClinicalAIProviderConfig | null => {
  const env = resolveEnv(input);
  const explicitProvider = normalizeProvider(env.AI_PROVIDER);

  const buildConfig = (provider: ClinicalAIProvider): ClinicalAIProviderConfig | null => {
    const apiKey = getProviderApiKey(provider, env)?.trim();
    if (!apiKey) return null;
    return {
      provider,
      apiKey,
      model: getProviderModel(provider, env)?.trim() || DEFAULT_PROVIDER_MODELS[provider],
      endpoint: getProviderEndpoint(provider, env),
    };
  };

  if (explicitProvider) {
    return buildConfig(explicitProvider);
  }

  return (
    buildConfig('gemini') ||
    buildConfig('openai') ||
    buildConfig('anthropic') ||
    buildConfig('deepseek')
  );
};

const parseOpenAIContent = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map(item => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const text = (item as { text?: string }).text;
          if (typeof text === 'string') return text;
        }
        return '';
      })
      .join('\n')
      .trim();
  }
  return '';
};

const parseAnthropicContent = (value: unknown): string => {
  if (!Array.isArray(value)) return '';
  return value
    .map(item => {
      if (!item || typeof item !== 'object') return '';
      const block = item as { type?: string; text?: string };
      return block.type === 'text' && typeof block.text === 'string' ? block.text : '';
    })
    .join('\n')
    .trim();
};

const generateGeminiText = async ({
  config,
  systemPrompt,
  userPrompt,
  temperature = 0.2,
  maxTokens = 1200,
}: GenerateClinicalAITextParams): Promise<string> => {
  const modelId = encodeURIComponent(config.model);
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(AI_PROVIDER_FETCH_TIMEOUT_MS),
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
    }
  );

  if (!response.ok) {
    const message = await response.text();
    throw new Error(`Gemini request failed (${response.status}): ${message}`);
  }

  const payload = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const parts = payload.candidates?.[0]?.content?.parts;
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
}: GenerateClinicalAITextParams): Promise<string> => {
  const response = await fetch(config.endpoint || 'https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(AI_PROVIDER_FETCH_TIMEOUT_MS),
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
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(`${config.provider} request failed (${response.status}): ${message}`);
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  return parseOpenAIContent(payload.choices?.[0]?.message?.content);
};

const generateAnthropicText = async ({
  config,
  systemPrompt,
  userPrompt,
  temperature = 0.2,
  maxTokens = 1200,
}: GenerateClinicalAITextParams): Promise<string> => {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal: AbortSignal.timeout(AI_PROVIDER_FETCH_TIMEOUT_MS),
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
    const message = await response.text();
    throw new Error(`Anthropic request failed (${response.status}): ${message}`);
  }

  const payload = (await response.json()) as { content?: unknown };
  return parseAnthropicContent(payload.content);
};

export const generateClinicalAIText = async (
  params: GenerateClinicalAITextParams
): Promise<string> => {
  if (params.config.provider === 'gemini') {
    return generateGeminiText(params);
  }
  if (params.config.provider === 'openai' || params.config.provider === 'deepseek') {
    return generateOpenAICompatibleText(params);
  }
  return generateAnthropicText(params);
};
