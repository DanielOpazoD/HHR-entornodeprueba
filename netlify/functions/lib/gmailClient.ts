import {
  buildRawGmailMimeMessage,
  encodeGmailMimeHeaderUtf8,
  resolveGmailRestCredentials,
  sendGmailRestMessage,
} from '../../../src/shared/mail/gmailRestTransport';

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

export const sendOperationalEmail = async (params: SendOperationalEmailParams) => {
  const credentials = resolveGmailRestCredentials(process.env, params.refreshToken);
  if (!credentials) {
    throw new Error(
      'Faltan credenciales de Gmail. Configura GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET y GMAIL_REFRESH_TOKEN.'
    );
  }

  const sender = params.sender ?? DEFAULT_GMAIL_SENDER;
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

  const raw = buildRawGmailMimeMessage({
    from: `${encodeGmailMimeHeaderUtf8(sender.name, true)} <${sender.email}>`,
    recipients: params.recipients,
    subject: params.subject,
    body: params.body,
    messageId: params.deliveryOptions?.messageId,
    alwaysEncodeSubject: true,
  });

  return sendGmailRestMessage({
    credentials,
    raw,
    timeoutMs: params.deliveryOptions?.timeoutMs,
  });
};
