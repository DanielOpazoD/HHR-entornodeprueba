const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

const createGmailHttpError = (message: string, status: number): Error =>
  Object.assign(new Error(message), { status, response: { status } });

export interface SendOperationalEmailParams {
  /** Hospital calendar date (YYYY-MM-DD) associated with the operational alert. */
  date?: string;
  recipients: string[];
  subject: string;
  body: string;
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

const buildMimeMessage = (params: SendOperationalEmailParams) => {
  const { recipients, subject, body, sender = DEFAULT_GMAIL_SENDER } = params;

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

  const mailBodyBase64 = Buffer.from(body, 'utf8').toString('base64');
  const headers = [
    'Content-Type: text/plain; charset=UTF-8',
    'MIME-Version: 1.0',
    'Content-Language: es-CL',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: inline',
    `From: ${encodeHeaderUtf8(sender.name)} <${sender.email}>`,
    'To: ' + recipients.join(', '),
    'Subject: ' + encodeHeaderUtf8(subject),
    ...(params.deliveryOptions ? ['Message-ID: ' + params.deliveryOptions.messageId] : []),
    '',
    mailBodyBase64,
  ];

  return headers.join('\r\n');
};

export const sendOperationalEmail = async (params: SendOperationalEmailParams) => {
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
