const { onRequest } = require('firebase-functions/v2/https');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const { MMRAD_ALLOWED_ROLES } = require('../auth/rolePredicates');
const {
  applySantiagoCors,
  authenticateSantiagoRequest,
  createRateLimiter,
  parseSantiagoJsonBody,
  resolveRequestClientKey,
} = require('../http/santiagoHttpBoundary');
const { searchMistypedCheckDigitExams } = require('./mmradRutSupport');
const { normalizeMmradUrl, withMMRADSession } = require('./mmradSession');
const {
  MmradDocumentUnavailable,
  examKey,
  fetchMmradPdfBuffer,
  fetchMmradPortalReceiptHtml,
  hydrateStructuredCtReports,
  searchExamRows,
} = require('./mmradSearchHtml');

const ALLOWED_ROLES_SET = new Set(MMRAD_ALLOWED_ROLES);

const readQueryParams = req => {
  if (typeof req.url === 'string' && req.url.includes('?')) {
    return new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1));
  }
  const params = new URLSearchParams();
  if (req.query && typeof req.query === 'object') {
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === 'string') params.set(key, value);
    }
  }
  return params;
};

const MAX_POST_BODY_BYTES = 16_384;

const readParamString = (source, key) => {
  if (!source) return null;
  if (typeof source.get === 'function') {
    const val = source.get(key);
    return typeof val === 'string' && val.length > 0 ? val : null;
  }
  const val = source[key];
  return typeof val === 'string' && val.length > 0 ? val : null;
};

const createMmradSearchSantiagoHandler = ({
  verifyIdToken,
  resolveRoleForEmail,
  withSession = withMMRADSession,
  isRateLimited = createRateLimiter(20, 60_000),
}) => {
  return async (req, res) => {
    const cors = applySantiagoCors(req, res, {
      methods: 'GET, POST, OPTIONS',
      headers: 'Authorization, Content-Type',
    });
    if (cors.handled) return undefined;

    if (req.method !== 'GET' && req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const auth = await authenticateSantiagoRequest(req, {
      verifyIdToken,
      resolveRoleForEmail,
      allowedRoles: ALLOWED_ROLES_SET,
      unauthenticatedMessage: 'Authentication required.',
      forbiddenMessage: 'Acceso denegado para MMRAD. Tu cuenta no tiene permiso para radiología.',
      unavailableMessage: 'No se pudo verificar el acceso a radiología. Reintenta.',
    });
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }

    if (isRateLimited(resolveRequestClientKey(req, auth.uid))) {
      res.set('Retry-After', '60');
      return res.status(429).json({
        error: 'Demasiadas solicitudes. Intente nuevamente en un minuto.',
      });
    }

    let paramSource;
    if (req.method === 'POST') {
      const parsedBody = parseSantiagoJsonBody(req, MAX_POST_BODY_BYTES);
      if (!parsedBody.ok) {
        return res.status(parsedBody.status).json({ error: parsedBody.error });
      }
      paramSource = parsedBody.value;
    } else {
      paramSource = readQueryParams(req);
    }

    const action = readParamString(paramSource, 'action');

    if (action === 'pdf') {
      const pdfUrl = normalizeMmradUrl(readParamString(paramSource, 'link'));
      if (!pdfUrl) {
        return res.status(400).json({ error: 'link MMRAD es requerido o no permitido' });
      }
      try {
        const result = await withSession(({ cookies }) => fetchMmradPdfBuffer(pdfUrl, cookies));
        if (!result.ok) {
          return res.status(502).json({
            error: 'El PDF de MMRAD supera el tamaño máximo permitido',
          });
        }
        res.status(200).set({
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline; filename="mmrad-report.pdf"',
          'Cache-Control': 'no-store',
          'Content-Length': String(result.buffer.length),
        });
        return res.end(result.buffer);
      } catch (error) {
        if (error instanceof MmradDocumentUnavailable) {
          return res.status(502).json({ error: error.message });
        }
        return res.status(500).json({ error: 'No se pudo obtener el PDF desde MMRAD.' });
      }
    }

    if (action === 'portalReceipt') {
      const receiptUrl = normalizeMmradUrl(readParamString(paramSource, 'link'));
      if (!receiptUrl) {
        return res.status(400).json({ error: 'link MMRAD es requerido o no permitido' });
      }
      try {
        const html = await withSession(({ cookies }) =>
          fetchMmradPortalReceiptHtml(receiptUrl, cookies)
        );
        res.status(200).set({
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        });
        return res.send(html);
      } catch (error) {
        if (error instanceof MmradDocumentUnavailable) {
          return res.status(502).json({ error: error.message });
        }
        return res.status(500).json({
          error: 'No se pudo obtener el comprobante portal desde MMRAD.',
        });
      }
    }

    const rut = readParamString(paramSource, 'rut');
    if (!rut) {
      return res.status(400).json({ error: 'RUT es requerido' });
    }

    const cleanRut = rut.replace(/\./g, '').trim();
    const checkDigitOnly = action === 'check-digit';
    const patientName = (readParamString(paramSource, 'name') || '').slice(0, 200);
    if (checkDigitOnly && !patientName.trim()) {
      return res.status(400).json({ error: 'Nombre del paciente requerido' });
    }

    try {
      const payload = await withSession(async ({ cookies, searchActionUrl }) => {
        if (!searchActionUrl) throw new Error('No se pudo iniciar sesión en MMRAD.');
        const from = readParamString(paramSource, 'from') || undefined;
        const to = readParamString(paramSource, 'to') || undefined;
        const search = patientId => searchExamRows(patientId, cookies, searchActionUrl, from, to);
        const exact = checkDigitOnly ? [] : (await search(cleanRut)).map(row => row.exam);
        const mistyped = patientName
          ? await searchMistypedCheckDigitExams({
              rut: cleanRut,
              patientName,
              search,
              key: examKey,
            })
          : null;
        const known = new Set(exact.map(examKey));
        const examenes = await hydrateStructuredCtReports(
          [...exact, ...(mistyped?.exams.filter(exam => !known.has(examKey(exam))) ?? [])],
          cookies
        );
        return {
          rut: cleanRut,
          examenes,
          ...(mistyped ? { check_digit_search: mistyped.complete ? 'complete' : 'partial' } : {}),
        };
      });
      return res.status(200).json(payload);
    } catch {
      return res.status(500).json({ error: 'No se pudo consultar MMRAD.' });
    }
  };
};

const createMmradSearchSantiagoFunction = dependencies => {
  const handler = createMmradSearchSantiagoHandler(dependencies);
  return onRequest(
    {
      region: 'southamerica-west1',
      invoker: 'public',
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      secrets: ['MMRAD_USERNAME', 'MMRAD_PASSWORD'],
      memory: '512MiB',
      cpu: 1,
      concurrency: 4,
      minInstances: 0,
      maxInstances: 10,
      timeoutSeconds: 60,
    },
    async (req, res) => {
      try {
        await handler(req, res);
      } catch {
        if (!res.headersSent) res.status(500).json({ error: 'No se pudo consultar MMRAD.' });
      }
    }
  );
};

module.exports = {
  createMmradSearchSantiagoFunction,
  createMmradSearchSantiagoHandler,
};
