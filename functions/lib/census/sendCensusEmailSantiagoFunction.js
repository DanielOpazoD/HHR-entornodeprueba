const { ADMIN_OR_HOSPITAL_NURSE_ROLES } = require('../auth/rolePredicates');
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
  assertAllowedMailRecipients,
  createConfiguredRecipientListLoader,
  normalizeEmailAddress,
  validateRecipientList,
} = require('../mail/recipientPolicy');
const { getHospitalRef } = require('../runtime/runtimeConfig');

const ALLOWED_ROLES = ADMIN_OR_HOSPITAL_NURSE_ROLES;
const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const GMAIL_TIMEOUT_MS = 20_000;
const ISO_DATE_REGEX = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/**
 * @typedef {{
 *   normalizeFirestoreDailyRecordDoc?: (raw: JsonRecord, docId: string) => DailyRecordDoc & { date: string };
 *   CensusEmailRequestPayloadSchema: { safeParse: (input: unknown) => { success: false } | { success: true; data: { date?: string; recipients?: string[]; nursesSignature?: string; body?: string; shareLink?: string } } };
 *   CensusEmailResponseSchema: { parse: (input: JsonRecord) => JsonRecord };
 *   CENSUS_DEFAULT_RECIPIENTS?: string[];
 *   MIN_EXCEL_SIZE: number;
 *   resolveUpcEmailBlockReason: (day: DailyRecordDoc, date: string) => string | null | undefined;
 *   resolveCensusEmailBlockReason?: (day: DailyRecordDoc, date: string) => string | null | undefined;
 *   censusMonthBlockReason: (records: DailyRecordDoc[], date: string) => string | null | undefined;
 *   buildCensusWorkbookPlan?: (input: { monthRecords: DailyRecordDoc[]; currentDateString: string; now: Date }) => { records: DailyRecordDoc[]; sheetDescriptors?: unknown };
 *   reserveCensusEmailDiagnoses: (record: DailyRecordDoc) => DailyRecordDoc;
 *   buildCensusMasterBuffer: (records: DailyRecordDoc[], options: { sheetDescriptors?: unknown }) => Promise<Buffer>;
 *   getCensusMasterFilename: (date: string) => string;
 *   validateExcelBuffer: (buffer: Buffer) => { valid: boolean; error?: string };
 *   validateExcelFilename: (name: string) => { valid: boolean; error?: string };
 *   generateCensusPassword: (date: string) => string;
 *   buildCensusEmailBody: (date: string, nursesSignature?: string) => string;
 *   buildCensusEmailSubject: (date: string) => string;
 * }} CensusEmailRuntime
 */

/**
 * @param {FirestoreDatabaseLike} db
 * @param {string} targetDate
 * @param {CensusEmailRuntime} runtime
 */
const loadAuthoritativeCensusMonthRecords = async (db, targetDate, runtime) => {
  const monthStart = `${targetDate.slice(0, 7)}-01`;
  const snapshot = await getHospitalRef(db)
    .collection('dailyRecords')
    .where('date', '>=', monthStart)
    .where('date', '<=', targetDate)
    .get();

  /** @type {Array<DailyRecordDoc & { date: string }>} */
  const records = [];
  snapshot.forEach?.(
    /** @param {FirestoreDocumentSnapshotLike<DailyRecordDoc>} doc */ doc => {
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
    }
  );
  return records.sort((a, b) => a.date.localeCompare(b.date));
};

/** @type {CensusEmailRuntime | null} */
let cachedRuntime = null;
const loadCensusEmailRuntime = () => {
  if (!cachedRuntime) {
    cachedRuntime = require('../generated/censusEmailRuntime.cjs');
  }
  return /** @type {CensusEmailRuntime} */ (cachedRuntime);
};

/**
 * @param {Buffer} rawBuffer
 * @param {string} password
 */
const defaultEncryptWorkbookBuffer = async (rawBuffer, password) => {
  const XlsxPopulate = require('xlsx-populate');
  const workbook = await XlsxPopulate.fromDataAsync(rawBuffer);
  const encrypted = await workbook.outputAsync({ password });
  return Buffer.isBuffer(encrypted) ? encrypted : Buffer.from(encrypted);
};

/**
 * @param {string} emailBody
 * @param {string} password
 */
const ensurePinInEmailBody = (emailBody, password) => {
  // Editors can paste yesterday's message. Replace any old key lines with the current one.
  const body = emailBody.replace(/^[ \t]*Clave Excel[ \t]*:.*(?:\r?\n|$)/gim, '').trim();
  const pinLine = `Clave Excel: ${password}`;
  const signature = body.search(/^(?:Saludos cordiales,?|━{3,})/im);
  if (signature < 0) return body ? `${body}\n\n${pinLine}` : pinLine;
  return [body.slice(0, signature).trimEnd(), pinLine, body.slice(signature)]
    .filter(Boolean)
    .join('\n\n');
};

/**
 * @typedef {{
 *   verifyIdToken: (token: string) => Promise<FirebaseAuthTokenLike & { uid: string }>;
 *   resolveRoleForEmail: ResolveRoleForEmailFn;
 *   firestore?: FirestoreDatabaseLike | null;
 *   getFirestore?: (() => FirestoreDatabaseLike | null) | null;
 *   env?: Record<string, string | undefined>;
 *   sendGmail?: typeof sendGmailMessage;
 *   loadRuntime?: () => CensusEmailRuntime;
 *   encryptWorkbook?: (rawBuffer: Buffer, password: string) => Promise<Buffer>;
 *   isRateLimited?: (key: string) => boolean;
 *   now?: () => Date;
 * }} SendCensusEmailDeps
 */

/** @param {SendCensusEmailDeps} deps */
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
    return typeof getFirestore === 'function' ? getFirestore() : null;
  };
  /**
   * @param {HttpRequestLike} req
   * @param {HttpResponseLike} res
   */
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

    const recipientPolicy = await assertAllowedMailRecipients({
      recipients: recipientValidation.recipients,
      role: auth.role,
      env,
      envKey: 'CENSUS_EMAIL_ALLOWED_DOMAINS',
      defaultDomains: DEFAULT_CENSUS_EMAIL_DOMAINS,
      extraExactEmails: Array.isArray(runtime.CENSUS_DEFAULT_RECIPIENTS)
        ? runtime.CENSUS_DEFAULT_RECIPIENTS.map(normalizeEmailAddress)
        : [],
      loadConfiguredListEmails,
    });
    if (!recipientPolicy.allowed) {
      return res.status(403).type('text/plain').send(recipientPolicy.error);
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

    const selectedDay = monthRecords.find(record => record.date === date);
    if (!selectedDay) {
      return res
        .status(404)
        .type('text/plain')
        .send('No hay registros guardados en el servidor para generar el Excel maestro.');
    }

    try {
      const preflightBlockReason =
        typeof runtime.resolveCensusEmailBlockReason === 'function'
          ? runtime.resolveCensusEmailBlockReason(selectedDay, date)
          : runtime.resolveUpcEmailBlockReason(selectedDay, date);
      if (preflightBlockReason)
        return res.status(409).type('text/plain').send(preflightBlockReason);

      const coverageError = runtime.censusMonthBlockReason(monthRecords, date);
      if (coverageError) return res.status(409).type('text/plain').send(coverageError);

      // Never trust client-supplied records or sheet descriptors: build the workbook plan
      // exclusively from authoritative Firestore dailyRecords.
      const cutoff = now();
      const workbookPlan =
        typeof runtime.buildCensusWorkbookPlan === 'function'
          ? runtime.buildCensusWorkbookPlan({
              monthRecords,
              currentDateString: date,
              now: cutoff,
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
      const resolvedBody = ensurePinInEmailBody(
        emailBody?.trim() || runtime.buildCensusEmailBody(date, nursesSignature),
        password
      );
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
          workbookCutoffMs: cutoff.getTime(),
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

/** @param {SendCensusEmailDeps} dependencies */
const createSendCensusEmailSantiagoFunction = dependencies =>
  createSantiagoHttpFunction(createSendCensusEmailSantiagoHandler(dependencies), {
    options: {
      secrets: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'],
      memory: '1GiB',
      concurrency: 4,
      maxInstances: 10,
      timeoutSeconds: 120,
    },
    /** @param {HttpResponseLike} res */
    onUnhandledError: res => {
      res.status(500).type('text/plain').send('No se pudo enviar el correo del censo diario.');
    },
  });

module.exports = {
  createSendCensusEmailSantiagoFunction,
  createSendCensusEmailSantiagoHandler,
  ensurePinInEmailBody,
};
