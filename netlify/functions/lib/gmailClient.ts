import { buildCensusEmailBody, buildCensusEmailSubject } from '../../../src/constants/email';

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

const createGmailHttpError = (message: string, status: number): Error =>
  Object.assign(new Error(message), { status, response: { status } });

interface SendCensusEmailParams {
  date: string;
  recipients: string[];
  attachmentBuffer?: ArrayBuffer | Buffer;
  attachmentName?: string;
  nursesSignature?: string;
  /** Optional explicit subject override for operational flows such as fuga notifications. */
  subject?: string;
  /** Optional plain-text body override. Defaults to the standard census email body when omitted. */
  body?: string;

  encryptionPin?: string;
  /**
   * Optional sender identity. Gmail only honours a From that belongs to the authorized mailbox
   * (or one of its verified aliases), so a different sender needs its own refresh token.
   */
  sender?: { name: string; email: string };
  /** Refresh token of the mailbox that owns `sender`; defaults to the institutional mailbox. */
  refreshToken?: string;
  /** Operational delivery uses bounded requests and a stable diagnostic Message-ID. */
  deliveryOptions?: { timeoutMs: number; messageId: string };
}

export const DEFAULT_GMAIL_SENDER = Object.freeze({
  name: 'Hospital Hanga Roa',
  email: 'hospitalizados@hospitalhangaroa.cl',
});

const resolveGmailCredentials = (refreshTokenOverride?: string) => {
  const clientId = process.env.GMAIL_CLIENT_ID;
  const clientSecret = process.env.GMAIL_CLIENT_SECRET;
  const refreshToken = refreshTokenOverride || process.env.GMAIL_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'Faltan credenciales de Gmail. Configura GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET y GMAIL_REFRESH_TOKEN.'
    );
  }

  return { clientId, clientSecret, refreshToken };
};

const fetchGmailAccessToken = async (
  credentials: { clientId: string; clientSecret: string; refreshToken: string },
  signal?: AbortSignal
): Promise<string> => {
  const tokenResponse = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: 'refresh_token',
    }),
    ...(signal ? { signal } : {}),
  });

  if (!tokenResponse.ok) {
    throw createGmailHttpError(
      `Gmail OAuth2 token exchange failed (HTTP ${tokenResponse.status}).`,
      tokenResponse.status
    );
  }

  const payload = (await tokenResponse.json()) as { access_token?: unknown };
  if (typeof payload.access_token !== 'string' || !payload.access_token) {
    throw new Error('Gmail OAuth2 token response omitted access_token.');
  }
  return payload.access_token;
};

const base64UrlEncode = (value: Buffer) =>
  value.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const encodeHeaderUtf8 = (value: string) =>
  `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;

const buildMimeMessage = (params: SendCensusEmailParams) => {
  const {
    date,
    recipients,
    attachmentBuffer,
    attachmentName,
    nursesSignature,
    subject,
    body,
    encryptionPin,
    sender = DEFAULT_GMAIL_SENDER,
  } = params;

  if (
    /[\r\n]/.test(sender.name) ||
    !/^[^\s<>@,;\r\n]+@[^\s<>@,;\r\n]+\.[^\s<>@,;\r\n]+$/.test(sender.email)
  ) {
    throw new Error('Remitente de correo inválido.');
  }
  if (
    params.deliveryOptions &&
    !/^<hhr-alert-[a-zA-Z0-9-]+@hospitalhangaroa\.cl>$/.test(params.deliveryOptions.messageId)
  ) {
    throw new Error('Referencia de correo inválida.');
  }
  const boundary = '----=_Part_0_123456789.123456789';
  const mailSubject = subject || buildCensusEmailSubject(date);
  const baseBody = body || buildCensusEmailBody(date, nursesSignature, encryptionPin);
  // Audit line removed per user request
  const mailBodyBase64 = Buffer.from(baseBody).toString('base64');
  const parts = [
    'Content-Type: multipart/mixed; boundary="' + boundary + '"',
    'MIME-Version: 1.0',
    'Content-Language: es-CL',
    `From: ${encodeHeaderUtf8(sender.name)} <${sender.email}>`,
    'To: ' + recipients.join(', '),
    'Subject: ' + encodeHeaderUtf8(mailSubject),
    ...(params.deliveryOptions ? ['Message-ID: ' + params.deliveryOptions.messageId] : []),
    '',
    '--' + boundary,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Language: es-CL',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: inline',
    '',
    mailBodyBase64,
    '',
  ];

  if (attachmentBuffer && attachmentName) {
    const attachmentBase64 = Buffer.isBuffer(attachmentBuffer)
      ? attachmentBuffer.toString('base64')
      : Buffer.from(attachmentBuffer).toString('base64');

    parts.push(
      '--' + boundary,
      'Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="' +
        attachmentName +
        '"',
      'MIME-Version: 1.0',
      'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename="' + attachmentName + '"',
      '',
      attachmentBase64
    );
  }

  parts.push('--' + boundary + '--');

  return parts.join('\r\n');
};

export const sendCensusEmail = async (params: SendCensusEmailParams) => {
  const credentials = resolveGmailCredentials(params.refreshToken);
  const mimeMessage = buildMimeMessage(params);
  const raw = base64UrlEncode(Buffer.from(mimeMessage));
  const signal = params.deliveryOptions
    ? AbortSignal.timeout(params.deliveryOptions.timeoutMs)
    : undefined;

  const accessToken = await fetchGmailAccessToken(credentials, signal);
  const response = await fetch(GMAIL_SEND_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
    ...(signal ? { signal } : {}),
  });

  if (!response.ok) {
    throw createGmailHttpError(`Gmail API send failed (HTTP ${response.status}).`, response.status);
  }

  return (await response.json()) as { id?: string; threadId?: string };
};
