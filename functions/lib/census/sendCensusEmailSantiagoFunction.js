const { ADMIN_OR_HOSPITAL_NURSE_ROLES, isAdminRole } = require('../auth/rolePredicates');
const {
  applySantiagoCors,
  authenticateSantiagoRequest,
  createRateLimiter,
  createSantiagoHttpFunction,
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
const { getHospitalRef } = require('../runtime/runtimeConfig');

const ALLOWED_ROLES = ADMIN_OR_HOSPITAL_NURSE_ROLES;
const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const GMAIL_TIMEOUT_MS = 20_000;
const ISO_DATE_REGEX = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const loadAuthoritativeCensusMonthRecords = async (db, targetDate, runtime) => {
  const monthStart = `${targetDate.slice(0, 7)}-01`;
  const snapshot = await getHospitalRef(db)
    .collection('dailyRecords')
    .where('date', '>=', monthStart)
    .where('date', '<=', targetDate)
    .get();

  const records = [];
  snapshot.forEach(doc => {
    const raw = doc.data() || {};
    const docId = typeof doc.id === 'string' && doc.id ? doc.id : raw.date;
    if (typeof docId !== 'string' || !ISO_DATE_REGEX.test(docId)) return;
    const normalized =
      typeof runtime.normalizeFirestoreDailyRecordDoc === 'function'
        ? runtime.normalizeFirestoreDailyRecordDoc(raw, docId)
        : { ...raw, date: docId };
    if (normalized && typeof normalized.date === 'string') {
      records.push(normalized);
    }
  });
  return records.sort((a, b) => a.date.localeCompare(b.date));
};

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
  String(env?.CENSUS_EMAIL_INCLUDE_PIN ?? 'false')
    .trim()
    .toLowerCase() === 'true';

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
  now = () => new Date(),
}) => {
  const loadConfiguredListEmails = createConfiguredRecipientListLoader({ firestore, getFirestore });
  const resolveFirestore = () => {
    if (firestore) return firestore;
    /** @type {unknown} */
    const getter = getFirestore;
    return typeof getter === 'function' ? getter() : null;
  };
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

    const parsedBody = parseSantiagoJsonBody(req, 256_000);
    if (!parsedBody.ok) {
      return res.status(parsedBody.status).type('text/plain').send(parsedBody.error);
    }

    const runtime = loadRuntime();
    const validatedBody = runtime.CensusEmailRequestPayloadSchema.safeParse(parsedBody.value);
    if (!validatedBody.success) {
      return res
        .status(400)
        .type('text/plain')
        .send('Solicitud inválida: payload de envío de censo inválido.');
    }

    const { date, recipients, nursesSignature, body: emailBody, shareLink } = validatedBody.data;

    if (typeof shareLink === 'string' && shareLink.trim().length > 0) {
      return res
        .status(400)
        .type('text/plain')
        .send('Solicitud inválida: el acceso por link al censo fue eliminado.');
    }

    if (typeof date !== 'string' || !ISO_DATE_REGEX.test(date)) {
      return res
        .status(400)
        .type('text/plain')
        .send('Solicitud inválida: falta la fecha o tiene formato inválido (YYYY-MM-DD).');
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

    const db = resolveFirestore();
    if (!db) {
      return res
        .status(503)
        .type('text/plain')
        .send('No se pudo leer el censo oficial desde el servidor.');
    }

    let monthRecords;
    try {
      monthRecords = await loadAuthoritativeCensusMonthRecords(db, date, runtime);
    } catch {
      return res
        .status(503)
        .type('text/plain')
        .send('No se pudo leer el censo oficial desde el servidor.');
    }

    if (monthRecords.length === 0 || !monthRecords.some(record => record.date === date)) {
      return res
        .status(404)
        .type('text/plain')
        .send('No hay registros guardados en el servidor para generar el Excel maestro.');
    }

    try {
      // Never trust client-supplied records or sheet descriptors: build the workbook plan
      // exclusively from authoritative Firestore dailyRecords.
      const workbookPlan =
        typeof runtime.buildCensusWorkbookPlan === 'function'
          ? runtime.buildCensusWorkbookPlan({
              monthRecords,
              currentDateString: date,
              now: now(),
            })
          : { records: monthRecords, sheetDescriptors: undefined };

      const attachmentBufferRaw = await runtime.buildCensusMasterBuffer(
        workbookPlan.records.map(runtime.reserveCensusEmailDiagnoses),
        {
          sheetDescriptors: workbookPlan.sheetDescriptors,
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

const createSendCensusEmailSantiagoFunction = dependencies =>
  createSantiagoHttpFunction(createSendCensusEmailSantiagoHandler(dependencies), {
    options: {
      secrets: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'],
      memory: '1GiB',
      concurrency: 4,
      maxInstances: 10,
      timeoutSeconds: 120,
    },
    onUnhandledError: res => {
      res.status(500).type('text/plain').send('No se pudo enviar el correo del censo diario.');
    },
  });

module.exports = {
  createSendCensusEmailSantiagoFunction,
  createSendCensusEmailSantiagoHandler,
  ensurePinInEmailBody,
};
