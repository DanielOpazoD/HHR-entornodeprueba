const { randomBytes, randomInt } = require('node:crypto');
const { normalizeDicomPatientId } = require('./mmradRutSupport');
const {
  MMRAD_BASE_URL,
  collectSetCookies,
  fetchWithHeaders,
  readBoundedResponse,
  withMMRADSession,
} = require('./mmradSession');
const {
  MMRAD_VIEWER,
  UNIVERSITAS_ORIGIN,
  isDicomUid,
  issueInstanceTicket,
  sealShareAccess,
  validatedWadoServer,
  viewerStudyFromHtml,
} = require('./mmradInstanceAccess');

const VIEWER_HOST = 'visorammym.mmrad.cl';
const SHORT_LINK = /https:\/\/visorammym\.mmrad\.cl\/s\/([A-Za-z0-9_-]{16,128})/g;
const PUBLIC_SESSION = /^[a-f0-9]{16,128}$/i;
const SERVER_AE = /^[A-Za-z0-9_-]{1,32}$/;

const object = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const text = (value, limit = 180) => (typeof value === 'string' ? value.slice(0, limit) : '');
const number = (value, fallback = 0) => {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
};

const isUniversitasLink = link => {
  try {
    const url = new URL(link);
    const params = [...url.searchParams.entries()];
    return (
      url.origin === MMRAD_BASE_URL &&
      params.some(([key, value]) => key.endsWith('_spage') && value.endsWith('/abrirestudio')) &&
      params.some(([key, value]) => key.endsWith('_idexamen') && /^\d{1,12}$/.test(value))
    );
  } catch {
    return false;
  }
};

const universitasShortLinkFromHtml = html => {
  const codes = new Set(
    [...String(html || '').matchAll(SHORT_LINK)].map(match => match[1]).filter(Boolean)
  );
  const [onlyCode] = codes;
  if (codes.size !== 1 || !onlyCode) throw new Error('MMRAD no entregó un enlace único al visor.');
  return onlyCode;
};

const publicSessionFromRedirect = location => {
  if (!location) throw new Error('El visor MMRAD no entregó una sesión pública.');
  const url = new URL(location, UNIVERSITAS_ORIGIN);
  const session = url.searchParams.get('public') ?? '';
  if (
    url.hostname !== VIEWER_HOST ||
    url.username ||
    url.password ||
    !PUBLIC_SESSION.test(session)
  ) {
    throw new Error('El visor MMRAD devolvió una sesión no válida.');
  }
  return session;
};

const shareCookieFrom = (setCookies, session) => {
  const match = setCookies
    .map(header =>
      /^(cc_public_share_[a-f0-9]{16,128})=([A-Za-z0-9._~%+/=-]{1,512})(?:;|$)/i.exec(header)
    )
    .find(found => found?.[1]?.toLowerCase() === `cc_public_share_${session}`.toLowerCase());
  if (!match?.[1] || !match[2]) throw new Error('El visor MMRAD no entregó su cookie de acceso.');
  const header = setCookies.find(value => value.startsWith(`${match[1]}=`)) ?? '';
  const maxAge = Number(/Max-Age=(\d{1,6})/i.exec(header)?.[1] ?? 600);
  return { cookie: `${match[1]}=${match[2]}`, ttlMs: Math.max(60_000, (maxAge - 30) * 1000) };
};

const loadUniversitasManifest = async (link, signal) => {
  const code = await withMMRADSession(async ({ cookies, searchActionUrl }) => {
    if (!searchActionUrl) throw new Error('No se pudo iniciar sesión en MMRAD.');
    const page = await fetchWithHeaders(link, {
      signal,
      headers: { Cookie: cookies, Referer: `${MMRAD_BASE_URL}/group/hhangaroa/examenes` },
    });
    return universitasShortLinkFromHtml(
      new TextDecoder('latin1').decode(await readBoundedResponse(page, 200_000))
    );
  }, signal);
  const redirect = await fetch(`${UNIVERSITAS_ORIGIN}/s/${code}`, { signal, redirect: 'manual' });
  const session = publicSessionFromRedirect(redirect.headers.get('location'));
  const { cookie, ttlMs } = shareCookieFrom(collectSetCookies(redirect), session);
  const response = await fetch(
    `${UNIVERSITAS_ORIGIN}/api/public/manifest?${new URLSearchParams({ session })}`,
    { signal, redirect: 'error', headers: { Accept: 'application/json', Cookie: cookie } }
  );
  const manifest = JSON.parse(
    new TextDecoder().decode(await readBoundedResponse(response, 5_000_000))
  );
  return { access: { session, cookie, ttlMs }, manifest };
};

const normalizeUniversitasStudy = (input, access, patientId, subject) => {
  const manifest = object(input);
  const study = object(manifest.study);
  const uid = study.studyInstanceUid;
  const server = manifest.serverAE;
  if (manifest.source !== 'public' || manifest.wadoRoot !== '/api/public/wado') {
    throw new Error('MMRAD devolvió un manifiesto inesperado.');
  }
  if (!isDicomUid(uid) || typeof server !== 'string' || !SERVER_AE.test(server)) {
    throw new Error('MMRAD devolvió un estudio no válido.');
  }
  if (!patientId) throw new Error('Falta el documento del paciente seleccionado.');
  if (!Array.isArray(manifest.series) || manifest.series.length > 100) {
    throw new Error('Series DICOM no válidas.');
  }
  const sealed = sealShareAccess(access);
  const seen = new Set();
  const series = [];
  for (const raw of manifest.series) {
    const item = object(raw);
    const seriesUid = item.seriesInstanceUid;
    if (!isDicomUid(seriesUid) || !Array.isArray(item.instances)) {
      throw new Error('Serie DICOM no válida.');
    }
    if (series.some(candidate => candidate.uid === seriesUid)) {
      throw new Error('Serie DICOM duplicada.');
    }
    const instances = item.instances
      .map(rawInstance => {
        const instance = object(rawInstance);
        const sop = instance.sopInstanceUid;
        if (!isDicomUid(sop) || seen.has(sop) || seen.size >= 8000) {
          throw new Error('Instancia DICOM no válida o duplicada.');
        }
        seen.add(sop);
        return {
          uid: sop,
          number: number(instance.instanceNumber),
          frames: Math.max(1, number(instance.numberOfFrames, 1)),
          ticket: issueInstanceTicket(
            {
              subject,
              study: uid,
              series: seriesUid,
              sop,
              server,
              viewer: 'universitas',
              session: sealed,
            },
            access.ttlMs
          ),
        };
      })
      .sort((a, b) => a.number - b.number || a.uid.localeCompare(b.uid));
    if (!instances.length) continue;
    series.push({
      uid: seriesUid,
      number: number(item.seriesNumber),
      description: text(item.description),
      modality: text(item.modality, 10),
      rows: 0,
      columns: 0,
      instances,
    });
  }
  if (!series.length) throw new Error('El estudio no contiene imágenes DICOM.');
  return {
    uid,
    patientId: normalizeDicomPatientId(patientId),
    date: text(study.date, 30),
    series: series.sort((a, b) => a.number - b.number),
  };
};

const sockJsMessages = body => {
  const messages = [];
  for (const line of String(body || '').split('\n')) {
    if (line.startsWith('c')) throw new Error('MMRAD cerró la conexión del visor.');
    if (!line.startsWith('a')) continue;
    const frames = JSON.parse(line.slice(1));
    if (!Array.isArray(frames)) throw new Error('Respuesta de MMRAD no válida.');
    for (const frame of frames) {
      messages.push(object(typeof frame === 'string' ? JSON.parse(frame) : null));
    }
  }
  return messages;
};

const loadVendorStudyMetadata = async (link, signal) => {
  const uid = await withMMRADSession(async ({ cookies, searchActionUrl }) => {
    if (!searchActionUrl) throw new Error('No se pudo iniciar sesión en MMRAD.');
    const page = await fetchWithHeaders(link, {
      signal,
      headers: { Cookie: cookies, Referer: `${MMRAD_BASE_URL}/group/hhangaroa` },
    });
    return viewerStudyFromHtml(
      new TextDecoder('latin1').decode(await readBoundedResponse(page, 1_000_000))
    );
  }, signal);
  const transport = `${MMRAD_VIEWER}/sockjs/${String(randomInt(1000)).padStart(3, '0')}/${randomBytes(8).toString('hex')}`;
  const request = async (url, body) => {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      body,
      redirect: 'error',
      signal,
      headers: {
        Referer: `${MMRAD_VIEWER}/viewer/${uid}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
    });
    if (response.status === 204) return '';
    return new TextDecoder().decode(await readBoundedResponse(response, 8_000_000));
  };
  const send = message =>
    request(`${transport}/xhr_send`, JSON.stringify([JSON.stringify(message)]));
  await request(`${MMRAD_VIEWER}/sockjs/info`);
  await request(`${transport}/xhr`, '');
  await send({ msg: 'connect', version: '1', support: ['1', 'pre2', 'pre1'] });
  let connected = false;
  for (let attempt = 0; attempt < 12 && !connected; attempt += 1) {
    for (const message of sockJsMessages(await request(`${transport}/xhr`, ''))) {
      if (message.msg === 'ping') await send({ msg: 'pong', id: message.id });
      if (message.msg === 'connected') connected = true;
    }
  }
  if (!connected) throw new Error('MMRAD no confirmó la conexión del visor.');
  await send({ msg: 'method', method: 'GetStudyMetadata', params: [uid], id: '1' });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    for (const message of sockJsMessages(await request(`${transport}/xhr`, ''))) {
      if (message.msg === 'ping') await send({ msg: 'pong', id: message.id });
      if (message.msg !== 'result' || message.id !== '1') continue;
      if (message.error || !message.result) throw new Error('MMRAD no autorizó el estudio DICOM.');
      return { uid, metadata: message.result };
    }
  }
  throw new Error('Se agotó el tiempo de conexión con el visor MMRAD.');
};

const normalizeVendorStudy = (input, uid, patientId, subject) => {
  const study = object(input);
  if (study.studyInstanceUid !== uid || !isDicomUid(uid)) {
    throw new Error('MMRAD devolvió otro estudio.');
  }
  if (!patientId) throw new Error('Falta el documento del paciente seleccionado.');
  if (!Array.isArray(study.seriesList) || study.seriesList.length > 100) {
    throw new Error('Series DICOM no válidas.');
  }
  const seen = new Set();
  const series = [];
  for (const raw of study.seriesList) {
    const item = object(raw);
    if (!isDicomUid(item.seriesInstanceUid) || !Array.isArray(item.instances)) {
      throw new Error('Serie DICOM no válida.');
    }
    const seriesUid = item.seriesInstanceUid;
    if (series.some(candidate => candidate.uid === seriesUid)) {
      throw new Error('Serie DICOM duplicada.');
    }
    const instances = item.instances
      .map(rawInstance => {
        const instance = object(rawInstance);
        const sop = instance.sopInstanceUid;
        if (!isDicomUid(sop) || seen.has(sop) || seen.size >= 8000) {
          throw new Error('Instancia DICOM no válida o duplicada.');
        }
        seen.add(sop);
        const server = validatedWadoServer(instance.wadouri, uid, seriesUid, sop);
        return {
          uid: sop,
          number: number(instance.instanceNumber),
          frames: Math.max(1, number(instance.numberOfFrames, 1)),
          ticket: issueInstanceTicket({ subject, study: uid, series: seriesUid, sop, server }),
        };
      })
      .sort((a, b) => a.number - b.number || a.uid.localeCompare(b.uid));
    if (!instances.length) continue;
    const first = object(item.instances[0]);
    series.push({
      uid: seriesUid,
      number: number(item.seriesNumber),
      description: text(item.seriesDescription),
      modality: text(item.modality || first.modality, 10),
      rows: number(first.rows),
      columns: number(first.columns),
      instances,
    });
  }
  if (!series.length) throw new Error('El estudio no contiene imágenes DICOM.');
  return {
    uid,
    patientId: normalizeDicomPatientId(patientId),
    date: text(study.studyDate, 30),
    series: series.sort((a, b) => a.number - b.number),
  };
};

module.exports = {
  isUniversitasLink,
  loadUniversitasManifest,
  loadVendorStudyMetadata,
  normalizeUniversitasStudy,
  normalizeVendorStudy,
  publicSessionFromRedirect,
  shareCookieFrom,
  sockJsMessages,
  universitasShortLinkFromHtml,
};
