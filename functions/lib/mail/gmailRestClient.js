const {
  buildRawGmailMimeMessage,
  resolveGmailRestCredentials,
  sanitizeGmailHeaderValue,
  sendGmailRestMessage,
} = require('../generated/sharedDailyRecordContracts.cjs');

const DEFAULT_SENDER = 'Hospital Hanga Roa <hospitalizados@hospitalhangaroa.cl>';
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * @typedef {{
 *   clientId: string;
 *   clientSecret: string;
 *   refreshToken: string;
 * }} GmailRestCredentials
 */

/**
 * @typedef {{
 *   filename: string;
 *   contentType?: string;
 *   buffer: Buffer | Uint8Array;
 * }} GmailAttachment
 */

/**
 * @typedef {{
 *   from: string;
 *   recipients: string[];
 *   subject: string;
 *   body: string;
 *   attachment?: GmailAttachment;
 *   messageId?: string;
 *   alwaysEncodeSubject?: boolean;
 * }} BuildRawMimeMessageParams
 */

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {GmailRestCredentials | null}
 */
const getGmailRestConfig = (env = process.env) => resolveGmailRestCredentials(env);

/**
 * @param {BuildRawMimeMessageParams} params
 * @returns {string}
 */
const buildRawMimeMessage = params => buildRawGmailMimeMessage(params);

/**
 * @param {{
 *   recipients?: string | string[];
 *   subject: string;
 *   body: string;
 *   attachment?: GmailAttachment;
 *   from?: string;
 *   timeoutMs?: number;
 *   env?: NodeJS.ProcessEnv;
 *   fetchImpl?: typeof fetch;
 * }} params
 * @returns {Promise<{ id: string }>}
 */
const sendGmailMessage = async ({
  recipients,
  subject,
  body,
  attachment,
  from = DEFAULT_SENDER,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env = process.env,
  fetchImpl = (url, init) => fetch(url, init),
}) => {
  const credentials = getGmailRestConfig(env);
  if (!credentials) {
    throw new Error('Gmail OAuth credentials are not configured.');
  }

  const normalizedRecipients = (Array.isArray(recipients) ? recipients : [recipients])
    .map(recipient => sanitizeGmailHeaderValue(recipient || ''))
    .filter(Boolean);
  if (normalizedRecipients.length === 0) {
    throw new Error('At least one email recipient is required.');
  }

  const raw = buildRawGmailMimeMessage({
    from,
    recipients: normalizedRecipients,
    subject,
    body,
    attachment,
    messageId: undefined,
  });

  const { id } = await sendGmailRestMessage({ credentials, raw, timeoutMs, fetchImpl });
  return { id };
};

module.exports = {
  DEFAULT_SENDER,
  buildRawMimeMessage,
  getGmailRestConfig,
  sendGmailMessage,
};
