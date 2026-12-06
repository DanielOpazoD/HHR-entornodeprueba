const { HttpsError } = require('firebase-functions/v2/https');
const { normalizeRecoveryEmail } = require('./accountPolicy');
const { getGmailRestConfig, sendPlainTextGmail } = require('../mail/gmailRestClient');

const assertRecoveryMailConfigured = () => {
  const config = getGmailRestConfig();
  if (!config) {
    throw new HttpsError(
      'unavailable',
      'La recuperación por correo aún no está disponible. Contacta al administrador.'
    );
  }
  return config;
};

const sendRecoveryMail = async ({ email, code }) => {
  assertRecoveryMailConfigured();
  const recipient = normalizeRecoveryEmail(email);
  if (!/^\d{8}$/.test(code)) throw new Error('Invalid recovery code');

  await sendPlainTextGmail({
    recipients: [recipient],
    subject: 'Codigo de recuperacion HHR',
    body: `Tu código de recuperación HHR es: ${code}\n\nVence 10 minutos después de solicitarlo y se puede usar una sola vez. Si no lo solicitaste, ignora este mensaje.`,
  });
};

module.exports = { sendRecoveryMail, assertRecoveryMailConfigured };
