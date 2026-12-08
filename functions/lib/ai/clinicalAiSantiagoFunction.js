const { onRequest } = require('firebase-functions/v2/https');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const { ADMIN_ONLY_ROLES, CLINICAL_DOCUMENT_PDF_RENDER_ROLES } = require('../auth/rolePredicates');
const {
  applySantiagoCors,
  authenticateSantiagoRequest,
  createRateLimiter,
  parseSantiagoJsonBody,
  resolveRequestClientKey,
} = require('../http/santiagoHttpBoundary');
const {
  SUPPORTED_ACTIONS,
  SUPPORTED_PROVIDERS,
  generateClinicalAIText,
  listClinicalAIProviderAvailability,
  loadClinicalAIRoutingConfig,
  resolveClinicalAIProviderConfig,
} = require('./clinicalAiProvider');
const {
  CLINICAL_DOCUMENT_MIN_TEXT_LENGTH,
  SUPPORTED_CODE_SEARCH_CATALOGS,
  buildAttachmentNamePrompt,
  buildClinicalDocumentImportPrompt,
  buildCodeSearchPrompt,
  parseClinicalImportJson,
  sanitizeClinicalImportText,
  sanitizeSuggestedAttachmentName,
  stripCodeFence,
} = require('./clinicalAiPrompts');

const SUPPORTED_PROVIDER_SET = new Set(SUPPORTED_PROVIDERS);

const normalizeRoutePath = req => {
  const rawPath = String(req.path || req.url || '/').split('?')[0] ?? '/';
  const trimmed = rawPath.replace(/\/+$/, '');
  return trimmed || '/';
};

const runWithSingleRetry = async fn => {
  try {
    return await fn();
  } catch {
    return fn();
  }
};

const createClinicalAiSantiagoHandler = ({
  firestore,
  verifyIdToken,
  resolveRoleForEmail,
  env = process.env,
  fetchImpl = (url, init) => fetch(url, init),
  generateTextImpl = generateClinicalAIText,
  loadRoutingConfigImpl = loadClinicalAIRoutingConfig,
  limiters = {
    cie10: createRateLimiter(10, 60_000),
    docImport: createRateLimiter(8, 60_000),
    attachmentName: createRateLimiter(20, 60_000),
  },
}) => {
  const resolveProvider = async action => {
    const routingConfig = await loadRoutingConfigImpl(firestore);
    return resolveClinicalAIProviderConfig({ env, action, routingConfig });
  };

  const handleAdminStatus = async (req, res) => {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const auth = await authenticateSantiagoRequest(req, {
      verifyIdToken,
      resolveRoleForEmail,
      allowedRoles: ADMIN_ONLY_ROLES,
    });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    return res.status(200).json({
      providers: listClinicalAIProviderAvailability(env).map(({ provider, configured, model }) => ({
        provider,
        configured,
        model,
      })),
    });
  };

  const handleAdminTest = async (req, res) => {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const auth = await authenticateSantiagoRequest(req, {
      verifyIdToken,
      resolveRoleForEmail,
      allowedRoles: ADMIN_ONLY_ROLES,
    });
    if (!auth.ok) return res.status(auth.status).json({ ok: false, message: auth.error });
    const body = parseSantiagoJsonBody(req, 16_000);
    if (!body.ok) return res.status(body.status).json({ ok: false, message: body.error });
    const { action, provider, model } = body.value;
    if (
      typeof action !== 'string' ||
      typeof provider !== 'string' ||
      !SUPPORTED_ACTIONS.has(action) ||
      !SUPPORTED_PROVIDER_SET.has(provider)
    ) {
      return res.status(400).json({ ok: false, message: 'Invalid AI provider test request' });
    }
    const providerConfig = resolveClinicalAIProviderConfig({
      env,
      action,
      routingConfig: {
        actions: {
          [action]: {
            enabled: true,
            provider,
            model: typeof model === 'string' && model.trim() ? model.trim() : null,
          },
        },
      },
    });
    if (!providerConfig) {
      return res.status(200).json({ ok: false, provider, message: 'AI not configured' });
    }
    try {
      await generateTextImpl({
        config: providerConfig,
        systemPrompt:
          'You are running a health check for a configured AI provider. Return a brief OK response.',
        userPrompt: 'Return only OK. No clinical, patient, or administrative data is included.',
        temperature: 0,
        maxTokens: 16,
        fetchImpl,
      });
      return res.status(200).json({
        ok: true,
        provider: providerConfig.provider,
        model: providerConfig.model,
        message: 'Provider test succeeded',
      });
    } catch {
      return res.status(502).json({ ok: false, message: 'AI provider test failed' });
    }
  };

  const handleCie10Search = async (req, res) => {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const auth = await authenticateSantiagoRequest(req, {
      verifyIdToken,
      resolveRoleForEmail,
      allowedRoles: CLINICAL_DOCUMENT_PDF_RENDER_ROLES,
    });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    if (limiters.cie10(resolveRequestClientKey(req, auth.uid))) {
      return res
        .status(429)
        .set({ 'Retry-After': '60' })
        .json({ error: 'Demasiadas solicitudes. Reintenta en un minuto.' });
    }
    const providerConfig = await resolveProvider('cie10_search');
    if (!providerConfig) {
      return res.status(200).json({ available: false, results: [], message: 'AI not configured' });
    }
    const body = parseSantiagoJsonBody(req, 8_000);
    if (!body.ok) {
      return res.status(body.status).json({ available: true, results: [], error: body.error });
    }
    const query = typeof body.value.query === 'string' ? body.value.query.trim() : '';
    const catalog = body.value.catalog === undefined ? 'cie10' : body.value.catalog;
    if (
      body.value.prompt !== undefined ||
      typeof catalog !== 'string' ||
      !SUPPORTED_CODE_SEARCH_CATALOGS.has(catalog) ||
      !query ||
      query.length > 500
    ) {
      return res.status(400).json({
        available: true,
        results: [],
        error: 'Payload inválido para búsqueda CIE-10.',
      });
    }
    if (query.length < 2) return res.status(200).json({ available: true, results: [] });

    try {
      const prompt = buildCodeSearchPrompt(catalog, query);
      const text = await runWithSingleRetry(() =>
        generateTextImpl({
          config: providerConfig,
          systemPrompt: prompt.systemPrompt,
          userPrompt: prompt.userPrompt,
          fetchImpl,
        })
      );
      const parsed = JSON.parse(stripCodeFence(text));
      const results = Array.isArray(parsed)
        ? parsed
            .filter(
              item =>
                item &&
                typeof item === 'object' &&
                typeof item.code === 'string' &&
                item.code.trim() &&
                typeof item.description === 'string' &&
                item.description.trim()
            )
            .map(item => ({
              code: item.code,
              description: item.description,
              category: typeof item.category === 'string' && item.category ? item.category : 'IA',
            }))
        : [];
      return res.status(200).json({ available: true, results });
    } catch {
      return res.status(200).json({ available: true, results: [], error: 'AI search failed' });
    }
  };

  const handleClinicalDocumentImport = async (req, res) => {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const auth = await authenticateSantiagoRequest(req, {
      verifyIdToken,
      resolveRoleForEmail,
      allowedRoles: CLINICAL_DOCUMENT_PDF_RENDER_ROLES,
    });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    if (limiters.docImport(resolveRequestClientKey(req, auth.uid))) {
      return res
        .status(429)
        .set({ 'Retry-After': '60' })
        .json({ error: 'Demasiadas solicitudes. Reintenta en un minuto.' });
    }
    const providerConfig = await resolveProvider('clinical_document_import');
    if (!providerConfig) {
      return res.status(200).json({ available: false, message: 'AI not configured' });
    }
    const body = parseSantiagoJsonBody(req, 256_000);
    if (!body.ok) return res.status(body.status).json({ error: body.error });
    const rawSource = typeof body.value.sourceText === 'string' ? body.value.sourceText : '';
    const sanitized = sanitizeClinicalImportText(rawSource);
    if (sanitized.length < CLINICAL_DOCUMENT_MIN_TEXT_LENGTH) {
      return res.status(400).json({
        error: 'Se requiere texto clinico extraido util para importar con IA.',
      });
    }
    try {
      const prompt = buildClinicalDocumentImportPrompt(sanitized);
      const aiText = await runWithSingleRetry(() =>
        generateTextImpl({
          config: providerConfig,
          systemPrompt: prompt.systemPrompt,
          userPrompt: prompt.userPrompt,
          temperature: 0.1,
          maxTokens: 1600,
          timeoutMs: 25_000,
          fetchImpl,
        })
      );
      const parsed = parseClinicalImportJson(aiText);
      if (!parsed.ok) return res.status(502).json({ error: parsed.error });
      return res.status(200).json({
        available: true,
        provider: providerConfig.provider,
        model: providerConfig.model,
        document: parsed.data,
      });
    } catch {
      return res.status(500).json({ error: 'Clinical document AI import failed' });
    }
  };

  const handleAttachmentName = async (req, res) => {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const auth = await authenticateSantiagoRequest(req, {
      verifyIdToken,
      resolveRoleForEmail,
      allowedRoles: CLINICAL_DOCUMENT_PDF_RENDER_ROLES,
    });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    if (limiters.attachmentName(resolveRequestClientKey(req, auth.uid))) {
      return res
        .status(429)
        .set({ 'Retry-After': '60' })
        .json({ error: 'Demasiadas solicitudes. Reintenta en un minuto.' });
    }
    const providerConfig = await resolveProvider('clinical_attachment_name_suggestion');
    if (!providerConfig) {
      return res.status(200).json({ available: false, message: 'AI not configured' });
    }
    const body = parseSantiagoJsonBody(req, 32_000);
    if (!body.ok) return res.status(body.status).json({ error: body.error });
    const attachment = body.value.attachment;
    if (
      !attachment ||
      typeof attachment !== 'object' ||
      typeof attachment.originalFileName !== 'string' ||
      !attachment.originalFileName.trim() ||
      typeof attachment.displayName !== 'string' ||
      typeof attachment.fileKind !== 'string'
    ) {
      return res.status(400).json({ error: 'Invalid attachment name request' });
    }
    try {
      const prompt = buildAttachmentNamePrompt(body.value);
      const aiText = await runWithSingleRetry(() =>
        generateTextImpl({
          config: providerConfig,
          systemPrompt: prompt.systemPrompt,
          userPrompt: prompt.userPrompt,
          temperature: 0.1,
          maxTokens: 80,
          timeoutMs: 20_000,
          fetchImpl,
        })
      );
      const suggestedName = sanitizeSuggestedAttachmentName(aiText, attachment.originalFileName);
      if (!suggestedName) {
        return res.status(502).json({ error: 'AI did not return a valid file name' });
      }
      return res.status(200).json({
        available: true,
        provider: providerConfig.provider,
        model: providerConfig.model,
        suggestedName,
      });
    } catch {
      return res.status(500).json({ error: 'Clinical attachment name suggestion failed' });
    }
  };

  return async (req, res) => {
    const cors = applySantiagoCors(req, res, { methods: 'GET, POST, OPTIONS' });
    if (cors.handled) return undefined;

    const route = normalizeRoutePath(req);
    if (route === '/admin-status') return handleAdminStatus(req, res);
    if (route === '/admin-test') return handleAdminTest(req, res);
    if (route === '/cie10-search') return handleCie10Search(req, res);
    if (route === '/clinical-document-import') return handleClinicalDocumentImport(req, res);
    if (route === '/clinical-attachment-name') return handleAttachmentName(req, res);
    return res.status(404).json({ error: 'AI endpoint not found' });
  };
};

const createClinicalAiSantiagoFunction = dependencies => {
  const handler = createClinicalAiSantiagoHandler(dependencies);
  return onRequest(
    {
      region: 'southamerica-west1',
      invoker: 'public',
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      secrets: ['GEMINI_API_KEY'],
      memory: '256MiB',
      cpu: 1,
      concurrency: 10,
      minInstances: 0,
      maxInstances: 10,
      timeoutSeconds: 60,
    },
    async (req, res) => {
      try {
        await handler(req, res);
      } catch {
        if (!res.headersSent) res.status(500).json({ error: 'AI request failed.' });
      }
    }
  );
};

module.exports = {
  createClinicalAiSantiagoFunction,
  createClinicalAiSantiagoHandler,
  parseClinicalImportJson,
  sanitizeClinicalImportText,
  sanitizeSuggestedAttachmentName,
};
