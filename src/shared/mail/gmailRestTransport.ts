const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

export interface GmailRestCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface GmailMimeAttachment {
  filename: string;
  contentType?: string;
  buffer: Uint8Array | Buffer;
}

export interface GmailMimeMessageParams {
  from: string;
  recipients: string[];
  subject: string;
  body: string;
  attachment?: GmailMimeAttachment;
  messageId?: string;
  alwaysEncodeSubject?: boolean;
}

export interface SendGmailRestMessageParams {
  credentials: GmailRestCredentials;
  raw: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export const sanitizeGmailHeaderValue = (value: unknown): string =>
  String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .trim();

export const encodeGmailMimeHeaderUtf8 = (value: string, alwaysEncode = false): string => {
  const clean = sanitizeGmailHeaderValue(value);
  if (!alwaysEncode && /^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
};

const createGmailHttpError = (message: string, status: number): Error =>
  Object.assign(new Error(message), { status, response: { status } });

export const resolveGmailRestCredentials = (
  env: Record<string, string | undefined> = process.env,
  refreshTokenOverride?: string
): GmailRestCredentials | null => {
  const clientId = String(env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = String(env.GMAIL_CLIENT_SECRET || '').trim();
  const refreshToken = String(refreshTokenOverride || env.GMAIL_REFRESH_TOKEN || '').trim();
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken };
};

export const buildRawGmailMimeMessage = ({
  from,
  recipients,
  subject,
  body,
  attachment,
  messageId,
  alwaysEncodeSubject = false,
}: GmailMimeMessageParams): string => {
  const encodedBody = Buffer.from(String(body || ''), 'utf8').toString('base64');
  const subjectHeader = `Subject: ${encodeGmailMimeHeaderUtf8(subject, alwaysEncodeSubject)}`;
  const messageIdLines = messageId ? [`Message-ID: ${messageId}`] : [];

  if (!attachment?.buffer || !attachment?.filename) {
    return Buffer.from(
      [
        `From: ${sanitizeGmailHeaderValue(from)}`,
        `To: ${recipients.join(', ')}`,
        subjectHeader,
        ...messageIdLines,
        'MIME-Version: 1.0',
        'Content-Language: es-CL',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        'Content-Disposition: inline',
        '',
        encodedBody,
      ].join('\r\n')
    ).toString('base64url');
  }

  const boundary = '----=_Part_HHR_Santiago_0_123456789';
  const safeFilename = sanitizeGmailHeaderValue(attachment.filename).replace(/"/g, "'");
  const contentType = sanitizeGmailHeaderValue(
    attachment.contentType || 'application/octet-stream'
  );
  const attachmentBase64 = Buffer.isBuffer(attachment.buffer)
    ? attachment.buffer.toString('base64')
    : Buffer.from(attachment.buffer).toString('base64');

  return Buffer.from(
    [
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      'MIME-Version: 1.0',
      'Content-Language: es-CL',
      `From: ${sanitizeGmailHeaderValue(from)}`,
      `To: ${recipients.join(', ')}`,
      subjectHeader,
      ...messageIdLines,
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

export const sendGmailRestMessage = async ({
  credentials,
  raw,
  timeoutMs,
  fetchImpl = (url, init) => fetch(url, init),
}: SendGmailRestMessageParams): Promise<{ id: string; threadId?: string }> => {
  const signal = typeof timeoutMs === 'number' ? AbortSignal.timeout(timeoutMs) : undefined;
  const tokenResponse = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: 'refresh_token',
    }),
    redirect: 'error',
    ...(signal ? { signal } : {}),
  });
  if (!tokenResponse.ok) {
    throw createGmailHttpError(
      `Gmail OAuth2 token exchange failed (HTTP ${tokenResponse.status}).`,
      tokenResponse.status
    );
  }
  const tokenPayload = (await tokenResponse.json()) as { access_token?: unknown };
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
    redirect: 'error',
    ...(signal ? { signal } : {}),
  });
  if (!sendResponse.ok) {
    throw createGmailHttpError(
      `Gmail API send failed (HTTP ${sendResponse.status}).`,
      sendResponse.status
    );
  }

  const payload = (await sendResponse.json().catch(() => ({}))) as {
    id?: unknown;
    threadId?: unknown;
  };
  return {
    id: typeof payload.id === 'string' ? payload.id : '',
    ...(typeof payload.threadId === 'string' ? { threadId: payload.threadId } : {}),
  };
};
