const { HttpsError } = require('firebase-functions/v2/https');
const { normalizeRecoveryEmail } = require('./accountPolicy');

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const RECOVERY_MAIL_TIMEOUT_MS = 15_000;

const assertRecoveryMailConfigured = () => {
  const clientId = process.env.GMAIL_CLIENT_ID;
  const clientSecret = process.env.GMAIL_CLIENT_SECRET;
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new HttpsError(
      'unavailable',
      'La recuperación por correo aún no está disponible. Contacta al administrador.'
    );
  }
  return { clientId, clientSecret, refreshToken };
};

const sendRecoveryMail = async ({ email, code }) => {
  const { clientId, clientSecret, refreshToken } = assertRecoveryMailConfigured();
  const recipient = normalizeRecoveryEmail(email);
  if (!/^\d{8}$/.test(code)) throw new Error('Invalid recovery code');

  const body = Buffer.from(
    `Tu código de recuperación HHR es: ${code}\n\nVence 10 minutos después de solicitarlo y se puede usar una sola vez. Si no lo solicitaste, ignora este mensaje.`,
    'utf8'
  ).toString('base64');
  const raw = Buffer.from(
    [
      'From: Hospital Hanga Roa <hospitalizados@hospitalhangaroa.cl>',
      `To: ${recipient}`,
      'Subject: Codigo de recuperacion HHR',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      body,
    ].join('\r\n')
  ).toString('base64url');

  const signal = AbortSignal.timeout(RECOVERY_MAIL_TIMEOUT_MS);
  const tokenResponse = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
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

  const sendResponse = await fetch(GMAIL_SEND_URL, {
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
};
module.exports = { sendRecoveryMail, assertRecoveryMailConfigured };
