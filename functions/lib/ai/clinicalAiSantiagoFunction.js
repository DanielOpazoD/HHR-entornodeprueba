const { onRequest } = require('firebase-functions/v2/https');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const {
  ADMIN_ONLY_ROLES,
  CLINICAL_DOCUMENT_PDF_RENDER_ROLES,
  MMRAD_ALLOWED_ROLES,
} = require('../auth/rolePredicates');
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

const SUPPORTED_PROVIDER_SET = new Set(SUPPORTED_PROVIDERS);
const CLINICAL_DOCUMENT_MIN_TEXT_LENGTH = 80;
const CLINICAL_DOCUMENT_IMPORT_FIELDS = [
  'antecedentes',
  'historiaEvolucionClinica',
  'examenesComplementarios',
  'diagnosticosEgreso',
  'planEgreso',
];
const ADMINISTRATIVE_IDENTIFIER_PATTERNS = [
  /\b(?:nombre(?:\s+completo)?|paciente)\s*:\s*[^.;\n]+[.;]?/gi,
  /\b(?:rut|run|r\.?\s*u\.?\s*t\.?)\s*:?\s*[0-9.\-kK]+[.;]?/gi,
  /\b(?:ficha|identificaci[oó]n)\s*:?\s*[A-Z0-9.\-_/]+[.;]?/gi,
];

const stripCodeFence = value => {
  const trimmed = String(value || '').trim();
  const match = trimmed.match(/```(?:json|text)?\s*([\s\S]*?)```/);
  return match?.[1]?.trim() ?? trimmed;
};

const normalizeImportText = value =>
  String(value || '')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const sanitizeClinicalImportText = value => {
  const normalized = normalizeImportText(value);
  if (!normalized) return '';
  return normalizeImportText(
    normalized
      .split('\n')
      .map(line =>
        ADMINISTRATIVE_IDENTIFIER_PATTERNS.reduce(
          (current, pattern) => current.replace(pattern, ''),
          line
        )
          .replace(/^[\s,;.:/-]+|[\s,;:/-]+$/g, '')
          .trim()
      )
      .filter(Boolean)
      .join('\n')
  );
};

const parseClinicalImportJson = raw => {
  try {
    const parsed = JSON.parse(stripCodeFence(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        error: 'La respuesta IA no tiene el formato esperado para generar la epicrisis.',
      };
    }
    const document = {};
    for (const field of CLINICAL_DOCUMENT_IMPORT_FIELDS) {
      if (typeof parsed[field] !== 'string') {
        return {
          ok: false,
          error: 'La respuesta IA no tiene el formato esperado para generar la epicrisis.',
        };
      }
      document[field] = sanitizeClinicalImportText(parsed[field]);
    }
    return { ok: true, data: document };
  } catch {
    return { ok: false, error: 'La respuesta IA no pudo leerse como JSON valido.' };
  }
};

const sanitizeSuggestedAttachmentName = (rawName, originalFileName) => {
  const cleaned = stripCodeFence(rawName)
    .replace(/^["']|["']$/g, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  const extMatch = String(originalFileName || '')
    .trim()
    .match(/\.([A-Za-z0-9]{1,8})$/);
  const extension = extMatch?.[1] ? `.${extMatch[1].toLowerCase()}` : '';
  const withoutTrailingExtension = extension
    ? cleaned.replace(/\.[A-Za-z0-9]{1,8}$/i, '').trim()
    : cleaned;
  const baseName = withoutTrailingExtension.slice(0, 80).trim();
  return baseName ? `${baseName}${extension}` : null;
};

const buildCie10Prompt = query => `
Eres un experto en codificación CIE-10 (Clasificación Internacional de Enfermedades, 10a revisión) en español.

El usuario busca: "${query}"

Responde ÚNICAMENTE con un array JSON de hasta 8 códigos CIE-10 más relevantes para esta búsqueda.
Cada elemento debe tener: code (código CIE-10), description (descripción en español), category (categoría).

Ejemplo de formato de respuesta (solo el JSON, sin texto adicional):
[
  {"code": "J18.9", "description": "Neumonía, no especificada", "category": "Respiratorias"},
  {"code": "J15.9", "description": "Neumonía bacteriana, no especificada", "category": "Respiratorias"}
]

IMPORTANTE: Responde SOLO con el JSON, sin explicaciones ni markdown.
`;

const buildClinicalDocumentImportPrompt = sourceText => ({
  systemPrompt: [
    'Eres un transformador de formato clinico para documentos hospitalarios en espanol.',
    'Tu tarea es ordenar contenido explicito de informes de traslado hacia una epicrisis de traslado.',
    'No diagnostiques, no resumas inventando y no agregues datos clinicos ausentes.',
    'Devuelve solo JSON valido, sin Markdown, sin comentarios y sin texto adicional.',
  ].join('\n'),
  userPrompt: [
    'Convierte el texto fuente en este JSON exacto:',
    '{"antecedentes":"","historiaEvolucionClinica":"","examenesComplementarios":"","diagnosticosEgreso":"","planEgreso":""}',
    '',
    'Reglas:',
    '- Usa solo informacion explicita del texto fuente.',
    '- Conserva negaciones, fechas, dosis, farmacos, procedimientos y nombres propios cuando aparezcan.',
    '- No copies identificadores administrativos del paciente dentro de las secciones: omite nombre, nombre completo, paciente, RUT, RUN, ficha o identificacion. Esos datos ya existen en el encabezado de la epicrisis.',
    '- Si una seccion no tiene informacion explicita, deja el string vacio.',
    '- planEgreso debe contener indicaciones y continuidad de manejo en el centro receptor cuando el informe de traslado lo indique.',
    '- No agregues conclusiones, diagnosticos, examenes ni tratamientos no mencionados.',
    '',
    'Texto fuente:',
    sourceText,
  ].join('\n'),
});

const buildAttachmentNamePrompt = request => ({
  systemPrompt: [
    'Eres un asistente clinico que propone nombres cortos y seguros para archivos adjuntos.',
    'No incluyas nombres de pacientes, RUT, ficha, telefonos ni otros identificadores personales.',
    'Devuelve solo un nombre de archivo, sin Markdown, sin comillas y sin explicaciones.',
  ].join('\n'),
  userPrompt: [
    'Sugiere un nombre visible para este adjunto clinico.',
    'Debe ser especifico, breve, en espanol clinico, y conservar la extension original si existe.',
    '',
    `Nombre original: ${request.attachment.originalFileName}`,
    `Nombre visible actual: ${request.attachment.displayName}`,
    `Tipo de archivo: ${request.attachment.fileKind}`,
    `MIME: ${request.attachment.contentType || 'desconocido'}`,
    `Tipo de documento clinico: ${
      request.document?.documentType || request.attachment.documentType || 'no especificado'
    }`,
    `Fecha de hospitalizacion/documento: ${
      request.document?.admissionDate ||
      request.attachment.admissionDate ||
      request.document?.sourceDailyRecordDate ||
      request.attachment.sourceDailyRecordDate ||
      'no especificada'
    }`,
    '',
    'Ejemplos de estilo: Eco abdomen ingreso.pdf, Foto herida evolucion.jpg, Informe cardiologia.pdf.',
  ].join('\n'),
});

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
      allowedRoles: MMRAD_ALLOWED_ROLES,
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
    const body = parseSantiagoJsonBody(req, 64_000);
    if (!body.ok) {
      return res.status(body.status).json({ available: true, results: [], error: body.error });
    }
    const query = typeof body.value.query === 'string' ? body.value.query.trim() : '';
    const customPrompt =
      typeof body.value.prompt === 'string' && body.value.prompt.trim()
        ? body.value.prompt.trim()
        : '';
    if (!query || query.length > 500 || customPrompt.length > 40_000) {
      return res.status(400).json({
        available: true,
        results: [],
        error: 'Payload inválido para búsqueda CIE-10.',
      });
    }
    if (query.length < 2) return res.status(200).json({ available: true, results: [] });

    try {
      const text = await runWithSingleRetry(() =>
        generateTextImpl({
          config: providerConfig,
          systemPrompt:
            'Eres un experto en codificación CIE-10 en español. Debes responder solo con JSON válido.',
          userPrompt: customPrompt || buildCie10Prompt(query),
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
          timeoutMs: 45_000,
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
