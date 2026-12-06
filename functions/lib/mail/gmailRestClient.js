const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const DEFAULT_SENDER = 'Hospital Hanga Roa <hospitalizados@hospitalhangaroa.cl>';
const DEFAULT_TIMEOUT_MS = 15_000;

const sanitizeHeaderValue = value =>
  String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .trim();

const encodeMimeHeaderUtf8 = value => {
  const clean = sanitizeHeaderValue(value);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
};

const getGmailRestConfig = (env = process.env) => {
  const clientId = String(env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = String(env.GMAIL_CLIENT_SECRET || '').trim();
  const refreshToken = String(env.GMAIL_REFRESH_TOKEN || '').trim();
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken };
};

const buildRawMimeMessage = ({ from, recipients, subject, body, attachment }) => {
  const encodedBody = Buffer.from(String(body || ''), 'utf8').toString('base64');
  if (!attachment?.buffer || !attachment?.filename) {
    return Buffer.from(
      [
        `From: ${sanitizeHeaderValue(from)}`,
        `To: ${recipients.join(', ')}`,
        `Subject: ${encodeMimeHeaderUtf8(subject)}`,
        'MIME-Version: 1.0',
        'Content-Language: es-CL',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodedBody,
      ].join('\r\n')
    ).toString('base64url');
  }

  const boundary = '----=_Part_HHR_Santiago_0_123456789';
  const safeFilename = sanitizeHeaderValue(attachment.filename).replace(/"/g, "'");
  const contentType = sanitizeHeaderValue(attachment.contentType || 'application/octet-stream');
  const attachmentBase64 = Buffer.isBuffer(attachment.buffer)
    ? attachment.buffer.toString('base64')
    : Buffer.from(attachment.buffer).toString('base64');

  return Buffer.from(
    [
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      'MIME-Version: 1.0',
      'Content-Language: es-CL',
      `From: ${sanitizeHeaderValue(from)}`,
      `To: ${recipients.join(', ')}`,
      `Subject: ${encodeMimeHeaderUtf8(subject)}`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Language: es-CL',
      'Content-Transfer-Encoding: base64',
      'Content-Disposition: inline',
      '',
      encodedBody,
      '',
      `--${boundary}`,
      `Content-Type: ${contentType}; name="${safeFilename}"`,
      'MIME-Version: 1.0',
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${safeFilename}"`,
      '',
      attachmentBase64,
      `--${boundary}--`,
    ].join('\r\n')
  ).toString('base64url');
};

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
  const config = getGmailRestConfig(env);
  if (!config) {
    throw new Error('Gmail OAuth credentials are not configured.');
  }

  const normalizedRecipients = (Array.isArray(recipients) ? recipients : [recipients])
    .map(sanitizeHeaderValue)
    .filter(Boolean);
  if (normalizedRecipients.length === 0) {
    throw new Error('At least one email recipient is required.');
  }

  const raw = buildRawMimeMessage({
    from,
    recipients: normalizedRecipients,
    subject,
    body,
    attachment,
  });

  const signal = AbortSignal.timeout(timeoutMs);
  const tokenResponse = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
      grant_type: 'refresh_token',
    }),
    signal,
  });
  if (!tokenResponse.ok) {
    throw new Error(`Gmail OAuth2 token exchange failed (HTTP ${tokenResponse.status}).`);
  }
  const tokenPayload = await tokenResponse.json();
  if (typeof tokenPayload?.access_token !== 'string' || !tokenPayload.access_token) {
    throw new Error('Gmail OAuth2 token response omitted access_token.');
  }

  const sendResponse = await fetchImpl(GMAIL_SEND_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenPayload.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
    signal,
  });
  if (!sendResponse.ok) {
    throw new Error(`Gmail API send failed (HTTP ${sendResponse.status}).`);
  }

  const payload = await sendResponse.json().catch(() => ({}));
  return { id: typeof payload?.id === 'string' ? payload.id : '' };
};

const sendPlainTextGmail = params => sendGmailMessage(params);

module.exports = {
  DEFAULT_SENDER,
  buildRawMimeMessage,
  getGmailRestConfig,
  sendGmailMessage,
  sendPlainTextGmail,
};
