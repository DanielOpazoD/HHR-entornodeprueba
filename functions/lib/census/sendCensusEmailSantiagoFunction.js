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
const { sendGmailMessage } = require('../mail/gmailRestClient');
const {
  DEFAULT_CENSUS_EMAIL_DOMAINS,
  MAX_EMAIL_RECIPIENTS,
  createConfiguredRecipientListLoader,
  evaluateRecipientPolicy,
  normalizeEmailAddress,
  resolveAllowedDomains,
  validateRecipientList,
} = require('../mail/recipientPolicy');

const ALLOWED_ROLES = ADMIN_OR_HOSPITAL_NURSE_ROLES;
const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const GMAIL_TIMEOUT_MS = 20_000;

let cachedRuntime = null;
const loadCensusEmailRuntime = () => {
  if (!cachedRuntime) {
    cachedRuntime = require('../generated/censusEmailRuntime.cjs');
  }
  return cachedRuntime;
};

const defaultEncryptWorkbookBuffer = async (rawBuffer, password) => {
  const XlsxPopulate = require('xlsx-populate');
  const workbook = await XlsxPopulate.fromDataAsync(rawBuffer);
  const encrypted = await workbook.outputAsync({ password });
  return Buffer.isBuffer(encrypted) ? encrypted : Buffer.from(encrypted);
};

const ensurePinInEmailBody = (emailBody, password) => {
  let finalBody = emailBody || '';
  if (!password || finalBody.includes(password)) return finalBody;
  const pinLine = `Clave Excel: ${password}`;
  if (finalBody.includes('Saludos cordiales,')) {
    return finalBody.replace('Saludos cordiales,', `${pinLine}\n\nSaludos cordiales,`);
  }
  if (finalBody.includes('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')) {
    return finalBody.replace(
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `${pinLine}\n\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
    );
  }
  return finalBody ? `${finalBody}\n\n${pinLine}` : pinLine;
};

const shouldIncludePinInBody = (env = process.env) =>
  String(env?.CENSUS_EMAIL_INCLUDE_PIN ?? 'true')
    .trim()
    .toLowerCase() !== 'false';

const createSendCensusEmailSantiagoHandler = ({
  verifyIdToken,
  resolveRoleForEmail,
  firestore = null,
  getFirestore = null,
  env = process.env,
  sendGmail = sendGmailMessage,
  loadRuntime = loadCensusEmailRuntime,
  encryptWorkbook = defaultEncryptWorkbookBuffer,
  isRateLimited = createRateLimiter(5, 60_000),
}) => {
  const loadConfiguredListEmails = createConfiguredRecipientListLoader({ firestore, getFirestore });
  return async (req, res) => {
    const cors = applySantiagoCors(req, res, { methods: 'POST, OPTIONS' });
    if (cors.handled) return undefined;

    if (req.method !== 'POST') {
      return res.status(405).type('text/plain').send('Método no permitido');
    }

    const auth = await authenticateSantiagoRequest(req, {
      verifyIdToken,
      resolveRoleForEmail,
      allowedRoles: ALLOWED_ROLES,
      unauthenticatedMessage: 'Authentication required.',
      forbiddenMessage: 'No autorizado para enviar correos de censo.',
      unavailableMessage: 'No se pudo verificar el acceso para enviar correos de censo.',
    });
    if (!auth.ok) {
      return res.status(auth.status).type('text/plain').send(auth.error);
    }

    if (isRateLimited(resolveRequestClientKey(req, auth.uid))) {
      res.set('Retry-After', '60');
      return res.status(429).json({
        error: 'Demasiadas solicitudes. Intente nuevamente en un minuto.',
      });
    }

    const parsedBody = parseSantiagoJsonBody(req, 10_000_000);
    if (!parsedBody.ok) {
      return res.status(400).type('text/plain').send(parsedBody.error);
    }

    const runtime = loadRuntime();
    const validatedBody = runtime.CensusEmailRequestPayloadSchema.safeParse(parsedBody.value);
    if (!validatedBody.success) {
      return res
        .status(400)
        .type('text/plain')
        .send('Solicitud inválida: payload de envío de censo inválido.');
    }

    const {
      date,
      records,
      recipients,
      nursesSignature,
      body: emailBody,
      shareLink,
      sheetDescriptors,
    } = validatedBody.data;

    if (typeof shareLink === 'string' && shareLink.trim().length > 0) {
      return res
        .status(400)
        .type('text/plain')
        .send('Solicitud inválida: el acceso por link al censo fue eliminado.');
    }

    if (!date || !Array.isArray(records) || records.length === 0) {
      return res
        .status(400)
        .type('text/plain')
        .send('Solicitud inválida: falta la fecha o los datos del censo.');
    }

    const monthRecords = records
      .filter(record => Boolean(record?.date))
      .sort((a, b) => a.date.localeCompare(b.date));
    if (monthRecords.length === 0) {
      return res
        .status(400)
        .type('text/plain')
        .send('No hay registros disponibles para generar el Excel maestro.');
    }

    const rawRecipients =
      Array.isArray(recipients) && recipients.length > 0
        ? recipients
        : runtime.CENSUS_DEFAULT_RECIPIENTS;
    const recipientValidation = validateRecipientList(rawRecipients, {
      maxRecipients: MAX_EMAIL_RECIPIENTS,
    });
    if (!recipientValidation.ok) {
      return res.status(400).type('text/plain').send(recipientValidation.error);
    }

    if (!isAdminRole(auth.role)) {
      const allowedDomains = resolveAllowedDomains(
        env,
        'CENSUS_EMAIL_ALLOWED_DOMAINS',
        DEFAULT_CENSUS_EMAIL_DOMAINS
      );
      const allowedExactEmails = new Set([
        ...(Array.isArray(runtime.CENSUS_DEFAULT_RECIPIENTS)
          ? runtime.CENSUS_DEFAULT_RECIPIENTS.map(normalizeEmailAddress)
          : []),
        ...(await loadConfiguredListEmails()),
      ]);
      const policy = evaluateRecipientPolicy({
        recipients: recipientValidation.recipients,
        role: auth.role,
        allowedDomains,
        allowedExactEmails,
      });
      if (!policy.allowed) {
        return res
          .status(403)
          .type('text/plain')
          .send(
            'Uno o más destinatarios no pertenecen a listas ni dominios institucionales autorizados. Solicita autorización a un administrador.'
          );
      }
    }

    try {
      const attachmentBufferRaw = await runtime.buildCensusMasterBuffer(
        monthRecords.map(runtime.reserveCensusEmailDiagnoses),
        {
          sheetDescriptors: Array.isArray(sheetDescriptors) ? sheetDescriptors : undefined,
        }
      );
      const attachmentName = runtime.getCensusMasterFilename(date);

      const bufferValidation = runtime.validateExcelBuffer(attachmentBufferRaw);
      if (!bufferValidation.valid) {
        return res
          .status(500)
          .type('text/plain')
          .send(
            `Error: El archivo Excel generado es inválido. ${bufferValidation.error} No se enviará el correo.`
          );
      }

      const filenameValidation = runtime.validateExcelFilename(attachmentName);
      if (!filenameValidation.valid) {
        return res
          .status(500)
          .type('text/plain')
          .send(`Error: El nombre del archivo es inválido. ${filenameValidation.error}`);
      }

      const password = runtime.generateCensusPassword(date);
      const includePin = shouldIncludePinInBody(env);
      const baseBody =
        emailBody ||
        runtime.buildCensusEmailBody(
          date,
          nursesSignature,
          includePin ? password || undefined : undefined
        );
      const resolvedBody = includePin ? ensurePinInEmailBody(baseBody, password) : baseBody;
      const encryptedAttachmentBuffer = await encryptWorkbook(attachmentBufferRaw, password);

      if (encryptedAttachmentBuffer.length < runtime.MIN_EXCEL_SIZE) {
        return res
          .status(500)
          .type('text/plain')
          .send(
            'Error: El archivo Excel encriptado es inválido o está vacío. No se enviará el correo.'
          );
      }

      // Single attempt: retrying after a timeout can deliver duplicate census emails with PHI.
      const gmailResponse = await sendGmail({
        recipients: recipientValidation.recipients,
        subject: runtime.buildCensusEmailSubject(date),
        body: resolvedBody,
        attachment: {
          filename: attachmentName,
          contentType: XLSX_MIME_TYPE,
          buffer: encryptedAttachmentBuffer,
        },
        timeoutMs: GMAIL_TIMEOUT_MS,
      });

      return res.status(200).json(
        runtime.CensusEmailResponseSchema.parse({
          success: true,
          message: 'Correo enviado correctamente.',
          gmailId: gmailResponse?.id || undefined,
          censusDate: date,
          exportPassword: password,
        })
      );
    } catch {
      return res
        .status(500)
        .type('text/plain')
        .send('No se pudo enviar el correo del censo diario.');
    }
  };
};

const createSendCensusEmailSantiagoFunction = dependencies => {
  const handler = createSendCensusEmailSantiagoHandler(dependencies);
  return onRequest(
    {
      region: 'southamerica-west1',
      invoker: 'public',
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      secrets: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'],
      memory: '1GiB',
      cpu: 1,
      concurrency: 4,
      minInstances: 0,
      maxInstances: 10,
      timeoutSeconds: 120,
    },
    async (req, res) => {
      try {
        await handler(req, res);
      } catch {
        if (!res.headersSent) {
          res.status(500).type('text/plain').send('No se pudo enviar el correo del censo diario.');
        }
      }
    }
  );
};

module.exports = {
  createSendCensusEmailSantiagoFunction,
  createSendCensusEmailSantiagoHandler,
  ensurePinInEmailBody,
};
