const { onRequest } = require('firebase-functions/v2/https');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const { ADMIN_OR_HOSPITAL_NURSE_ROLES, isAdminRole } = require('../auth/rolePredicates');
const {
  applySantiagoCors,
  authenticateSantiagoRequest,
  createRateLimiter,
  parseSantiagoJsonBody,
  resolveRequestClientKey,
} = require('../http/santiagoHttpBoundary');
const { sendPlainTextGmail } = require('../mail/gmailRestClient');
const {
  DEFAULT_FUGA_EMAIL_DOMAINS,
  EMAIL_ADDRESS_REGEX,
  MAX_EMAIL_RECIPIENTS,
  createConfiguredRecipientListLoader,
  evaluateRecipientPolicy,
  resolveAllowedDomains,
  validateRecipientList,
} = require('../mail/recipientPolicy');

const EMAIL_REGEX = EMAIL_ADDRESS_REGEX;

const normalizeText = value =>
  String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

const isPsychiatrySpecialty = value => {
  const normalized = normalizeText(value);
  return normalized === 'psiquiatria' || normalized.includes('psiquiatr');
};

const normalizeRecipientList = input => {
  if (Array.isArray(input)) {
    return input
      .map(value =>
        String(value || '')
          .trim()
          .toLowerCase()
      )
      .filter(Boolean);
  }
  return String(input || '')
    .split(/[;,\n\s]+/)
    .map(value => value.trim().toLowerCase())
    .filter(Boolean);
};

const formatDateDDMMYYYY = isoDate => {
  const match = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : String(isoDate || '');
};

/**
 * @param {{ specialty?: string, recipients?: string[], testMode?: boolean, testRecipient?: string, env?: Record<string, string | undefined> }} [options]
 */
const resolveFugaRecipients = (options = {}) => {
  const { specialty, recipients, testMode = false, testRecipient, env = process.env } = options;
  if (testMode) {
    const normalized = normalizeRecipientList(testRecipient)[0];
    return { mode: 'test', recipients: normalized ? [normalized] : [] };
  }
  if (isPsychiatrySpecialty(specialty)) {
    return {
      mode: 'automatic',
      recipients: normalizeRecipientList(env?.FUGA_PSYCHIATRY_RECIPIENTS),
    };
  }
  return { mode: 'manual', recipients: normalizeRecipientList(recipients) };
};

/**
 * @param {{ automaticMessage: string, nursesSignature?: string, note?: string }} options
 */
const buildFugaNotificationBody = ({ automaticMessage, nursesSignature, note }) => {
  const automaticBlock = String(automaticMessage || '').trim();
  const trimmedNote = typeof note === 'string' ? note.trim() : '';
  const trimmedSignature = typeof nursesSignature === 'string' ? nursesSignature.trim() : '';
  const signatureBlock = [
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    trimmedSignature,
    'Enfermería - Servicio Hospitalizados',
    'Hospital Hanga Roa',
    'Anexo MINSAL 328388',
  ]
    .filter(Boolean)
    .join('\n');

  if (!trimmedNote) return `${automaticBlock}\n\n${signatureBlock}`;
  return `${automaticBlock}\n\nNota complementaria (ingresada por enfermería):\n${trimmedNote}\n\n${signatureBlock}`;
};

const isNonEmptyString = value => typeof value === 'string' && value.trim().length > 0;

const validateFugaPayload = body => {
  if (
    !isNonEmptyString(body.patientName) ||
    !isNonEmptyString(body.rut) ||
    !isNonEmptyString(body.diagnosis) ||
    !isNonEmptyString(body.bedName) ||
    !isNonEmptyString(body.recordDate) ||
    !isNonEmptyString(body.time) ||
    !isNonEmptyString(body.automaticMessage)
  ) {
    return false;
  }
  if (
    body.recipients !== undefined &&
    (!Array.isArray(body.recipients) ||
      body.recipients.length > MAX_EMAIL_RECIPIENTS ||
      body.recipients.some(
        item =>
          typeof item !== 'string' || item.trim().length > 254 || !EMAIL_REGEX.test(item.trim())
      ))
  ) {
    return false;
  }
  if (
    body.testRecipient !== undefined &&
    (typeof body.testRecipient !== 'string' ||
      body.testRecipient.trim().length > 254 ||
      !EMAIL_REGEX.test(body.testRecipient.trim()))
  ) {
    return false;
  }
  return true;
};

const createSendFugaNotificationSantiagoHandler = ({
  verifyIdToken,
  resolveRoleForEmail,
  firestore = null,
  getFirestore = null,
  env = process.env,
  sendMailImpl = sendPlainTextGmail,
  isRateLimited = createRateLimiter(5, 60_000),
}) => {
  const loadConfiguredListEmails = createConfiguredRecipientListLoader({ firestore, getFirestore });
  return async (req, res) => {
    const cors = applySantiagoCors(req, res, { methods: 'POST, OPTIONS' });
    if (cors.handled) return undefined;
    if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });

    const auth = await authenticateSantiagoRequest(req, {
      verifyIdToken,
      resolveRoleForEmail,
      allowedRoles: ADMIN_OR_HOSPITAL_NURSE_ROLES,
      forbiddenMessage: 'No autorizado para enviar notificaciones de fuga.',
    });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    if (isRateLimited(resolveRequestClientKey(req, auth.uid))) {
      return res
        .status(429)
        .set({ 'Retry-After': '60' })
        .json({ error: 'Demasiadas solicitudes. Reintenta en un minuto.' });
    }

    const parsedBody = parseSantiagoJsonBody(req, 64_000);
    if (!parsedBody.ok) return res.status(parsedBody.status).json({ error: parsedBody.error });
    const payload = parsedBody.value;
    if (!validateFugaPayload(payload)) {
      return res.status(400).json({ error: 'Solicitud inválida para notificación de fuga.' });
    }

    if (payload.testMode && !isAdminRole(auth.role)) {
      return res.status(403).json({ error: 'Solo un usuario admin puede usar modo prueba.' });
    }

    const resolved = resolveFugaRecipients({
      specialty: payload.specialty,
      recipients: payload.recipients,
      testMode: Boolean(payload.testMode),
      testRecipient: payload.testRecipient,
      env,
    });
    if (resolved.recipients.length === 0) {
      const error =
        resolved.mode === 'automatic'
          ? 'No hay destinatarios automáticos configurados para Psiquiatría.'
          : resolved.mode === 'test'
            ? 'Debes ingresar un correo de prueba válido.'
            : 'Debes ingresar al menos un correo destinatario para enviar la notificación.';
      return res.status(400).json({ error });
    }
    const recipientValidation = validateRecipientList(resolved.recipients, {
      maxRecipients: MAX_EMAIL_RECIPIENTS,
    });
    if (!recipientValidation.ok) {
      return res.status(400).json({ error: recipientValidation.error });
    }

    if (!isAdminRole(auth.role)) {
      const allowedDomains = resolveAllowedDomains(
        env,
        'FUGA_EMAIL_ALLOWED_DOMAINS',
        DEFAULT_FUGA_EMAIL_DOMAINS
      );
      const allowedExactEmails = new Set([
        ...normalizeRecipientList(env?.FUGA_PSYCHIATRY_RECIPIENTS),
        ...(await loadConfiguredListEmails()),
      ]);
      const policy = evaluateRecipientPolicy({
        recipients: recipientValidation.recipients,
        role: auth.role,
        allowedDomains,
        allowedExactEmails,
      });
      if (!policy.allowed) {
        return res.status(403).json({
          error:
            'Uno o más destinatarios no pertenecen a listas ni dominios institucionales autorizados. Solicita autorización a un administrador.',
        });
      }
    }

    const subject = `Notificación de fuga paciente ${payload.patientName} - ${formatDateDDMMYYYY(payload.recordDate)}`;
    const body = buildFugaNotificationBody(payload);

    try {
      // Single attempt: duplicate fuga notification is worse than a retryable failure.
      const gmailResponse = await sendMailImpl({
        recipients: recipientValidation.recipients,
        subject,
        body,
        env,
      });
      return res.status(200).json({
        success: true,
        message: 'Notificación de fuga enviada correctamente.',
        gmailId: gmailResponse?.id || '',
      });
    } catch {
      return res.status(500).json({ error: 'Error enviando notificación de fuga.' });
    }
  };
};

const createSendFugaNotificationSantiagoFunction = dependencies => {
  const handler = createSendFugaNotificationSantiagoHandler(dependencies);
  return onRequest(
    {
      region: 'southamerica-west1',
      invoker: 'public',
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      secrets: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'],
      memory: '256MiB',
      cpu: 1,
      concurrency: 10,
      minInstances: 0,
      maxInstances: 5,
      timeoutSeconds: 30,
    },
    async (req, res) => {
      try {
        await handler(req, res);
      } catch {
        if (!res.headersSent) {
          res.status(500).json({ error: 'Error enviando notificación de fuga.' });
        }
      }
    }
  );
};

module.exports = {
  buildFugaNotificationBody,
  createSendFugaNotificationSantiagoFunction,
  createSendFugaNotificationSantiagoHandler,
  resolveFugaRecipients,
};
