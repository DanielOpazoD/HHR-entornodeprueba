const {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} = require('node:crypto');

const MMRAD_VIEWER = 'https://hhangaroavisor.mmrad.cl:4446';
const WADO_ROOT = 'http://172.16.20.110:1000/wado/HHANGAROA';
const UNIVERSITAS_ORIGIN = 'https://visorammym.mmrad.cl';
const PUBLIC_SESSION = /^[a-f0-9]{16,128}$/i;
const SERVER = /^[a-zA-Z0-9_-]{1,100}$/;
const SEALED_SESSION = /^[A-Za-z0-9_-]{30,400}$/;

class InstanceAccessError extends Error {
  constructor() {
    super('Acceso DICOM no válido.');
  }
}

class InstanceTicketExpiredError extends Error {
  constructor() {
    super('El acceso al estudio venció.');
  }
}

const isDicomUid = value =>
  typeof value === 'string' && value.length <= 64 && /^\d+(?:\.\d+)+$/.test(value);

const mmradSecret = () => {
  const password = process.env.MMRAD_PASSWORD;
  if (!password) throw new InstanceAccessError();
  return password;
};

const signature = payload =>
  createHmac('sha256', mmradSecret()).update('hhr-dicom-instance-v1\0').update(payload).digest();

const shareKey = () =>
  createHash('sha256').update('hhr-dicom-share-session-v1\0').update(mmradSecret()).digest();

const viewerStudyFromHtml = html => {
  const studies = new Set();
  for (const match of String(html || '').matchAll(/<iframe\b[^>]*\ssrc\s*=\s*["']([^"']+)["']/gi)) {
    const rawSrc = match[1];
    if (!rawSrc) continue;
    let url;
    try {
      url = new URL(rawSrc.replace(/&amp;/g, '&'));
    } catch {
      continue;
    }
    const uid = url.pathname.match(/^\/viewer\/(\d+(?:\.\d+)+)\/?$/)?.[1];
    if (
      url.origin === MMRAD_VIEWER &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      isDicomUid(uid)
    ) {
      studies.add(uid);
    }
  }
  const [onlyStudy] = studies;
  if (studies.size !== 1 || !onlyStudy) {
    throw new Error('MMRAD no entregó un enlace único y permitido al estudio DICOM.');
  }
  return onlyStudy;
};

const validatedWadoServer = (raw, study, series, sop) => {
  if (typeof raw !== 'string') throw new Error('Falta el original DICOM.');
  const url = new URL(raw, MMRAD_VIEWER);
  if (
    url.origin !== MMRAD_VIEWER ||
    url.pathname !== '/__wado_proxy' ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error('Destino DICOM no permitido.');
  }
  const query = url.searchParams;
  if ([...query.keys()].sort().join(',') !== 'serverId,url') {
    throw new Error('Parámetros DICOM no permitidos.');
  }
  const server = query.get('serverId') || '';
  if (!SERVER.test(server)) throw new Error('Servidor DICOM no válido.');
  const nested = new URL(query.get('url') || '');
  if (
    `${nested.origin}${nested.pathname}` !== WADO_ROOT ||
    nested.username ||
    nested.password ||
    nested.hash
  ) {
    throw new Error('Destino WADO no permitido.');
  }
  const expected = {
    requestType: 'WADO',
    studyUID: study,
    seriesUID: series,
    objectUID: sop,
    contentType: 'application/dicom',
  };
  if (
    [...nested.searchParams.keys()].sort().join(',') !== Object.keys(expected).sort().join(',') ||
    Object.entries(expected).some(([key, value]) => nested.searchParams.get(key) !== value)
  ) {
    throw new Error('El original DICOM no corresponde al estudio solicitado.');
  }
  return server;
};

const issueInstanceTicket = (value, ttlMs = 30 * 60_000, now = Date.now()) => {
  const payload = Buffer.from(
    JSON.stringify({ ...value, expires: now + Math.min(ttlMs, 30 * 60_000) })
  ).toString('base64url');
  return `${payload}.${signature(payload).toString('base64url')}`;
};

const verifyInstanceTicket = (
  ticket,
  subject,
  now = Date.now(),
  { requireUniversitas = false } = {}
) => {
  if (typeof ticket !== 'string' || ticket.length > 1500) throw new InstanceAccessError();
  const parts = ticket.split('.');
  const [payloadPart, signaturePart] = parts;
  if (parts.length !== 2 || !payloadPart || !signaturePart) throw new InstanceAccessError();
  const received = Buffer.from(signaturePart, 'base64url');
  const expected = signature(payloadPart);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    throw new InstanceAccessError();
  }
  let value;
  try {
    value = JSON.parse(Buffer.from(payloadPart, 'base64url').toString());
  } catch {
    throw new InstanceAccessError();
  }
  const isUniversitas = value?.viewer === 'universitas';
  if (
    !value ||
    typeof value !== 'object' ||
    typeof subject !== 'string' ||
    !subject ||
    value.subject !== subject ||
    !Number.isFinite(value.expires) ||
    ![value.study, value.series, value.sop].every(isDicomUid) ||
    typeof value.server !== 'string' ||
    !SERVER.test(value.server) ||
    (requireUniversitas && !isUniversitas) ||
    (value.viewer !== undefined &&
      (!isUniversitas || typeof value.session !== 'string' || !SEALED_SESSION.test(value.session)))
  ) {
    throw new InstanceAccessError();
  }
  if (value.expires <= now) throw new InstanceTicketExpiredError();
  return value;
};

const verifyUniversitasTicket = (ticket, subject, now = Date.now()) =>
  verifyInstanceTicket(ticket, subject, now, { requireUniversitas: true });

const sealShareAccess = access => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', shareKey(), iv);
  const plain = JSON.stringify({ session: access.session, cookie: access.cookie });
  const sealed = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
};

const openShareAccess = sealed => {
  const raw = Buffer.from(String(sealed), 'base64url');
  if (raw.length < 29) throw new InstanceAccessError();
  let access;
  try {
    const decipher = createDecipheriv('aes-256-gcm', shareKey(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    access = JSON.parse(
      Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString()
    );
  } catch {
    throw new InstanceAccessError();
  }
  const session = typeof access?.session === 'string' ? access.session : '';
  const cookie = typeof access?.cookie === 'string' ? access.cookie : '';
  if (
    !PUBLIC_SESSION.test(session) ||
    !cookie.toLowerCase().startsWith(`cc_public_share_${session}=`.toLowerCase())
  ) {
    throw new InstanceAccessError();
  }
  return { session, cookie };
};

const universitasInstanceRequest = ticket => {
  const access = openShareAccess(ticket.session);
  return {
    url: `${UNIVERSITAS_ORIGIN}/api/public/wado/${encodeURIComponent(ticket.server)}?${new URLSearchParams(
      {
        requestType: 'WADO',
        studyUID: ticket.study,
        seriesUID: ticket.series,
        objectUID: ticket.sop,
        contentType: 'application/dicom',
        shareSession: access.session,
      }
    )}`,
    cookie: access.cookie,
  };
};

const instanceWadoUrl = ticket => {
  const inner = new URL(WADO_ROOT);
  inner.search = new URLSearchParams({
    requestType: 'WADO',
    studyUID: ticket.study,
    seriesUID: ticket.series,
    objectUID: ticket.sop,
    contentType: 'application/dicom',
  }).toString();
  return `${MMRAD_VIEWER}/__wado_proxy?${new URLSearchParams({
    serverId: ticket.server,
    url: inner.href,
  })}`;
};

module.exports = {
  InstanceAccessError,
  InstanceTicketExpiredError,
  MMRAD_VIEWER,
  UNIVERSITAS_ORIGIN,
  instanceWadoUrl,
  isDicomUid,
  issueInstanceTicket,
  openShareAccess,
  sealShareAccess,
  universitasInstanceRequest,
  validatedWadoServer,
  verifyInstanceTicket,
  verifyUniversitasTicket,
  viewerStudyFromHtml,
};
