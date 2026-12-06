const MMRAD_BASE_URL = 'https://ris.mmrad.cl';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const MMRAD_FETCH_TIMEOUT_MS = 15_000;
const SESSION_REUSE_MS = 10 * 60_000;

class BoundedResponseTooLargeError extends Error {
  constructor() {
    super('El archivo supera el tamaño permitido por la conexión.');
    this.name = 'BoundedResponseTooLargeError';
  }
}

const readResponseWithinLimit = async (response, maxBytes) => {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => undefined);
    return null;
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const buffer = Buffer.from(await response.arrayBuffer());
    return buffer.length > maxBytes ? null : buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
};

const readBoundedResponse = async (response, limit) => {
  if (!response.ok || !response.body) throw new Error('MMRAD no pudo entregar el estudio.');
  const bytes = await readResponseWithinLimit(response, limit);
  if (!bytes) throw new BoundedResponseTooLargeError();
  return bytes;
};

const getCredentials = () => {
  const username = process.env.MMRAD_USERNAME?.trim();
  const password = process.env.MMRAD_PASSWORD?.trim();
  if (!username || !password) {
    throw new Error(
      'MMRAD credentials not configured. Set MMRAD_USERNAME and MMRAD_PASSWORD secrets.'
    );
  }
  return { username, password };
};

const collectSetCookies = response => {
  if (typeof response.headers?.getSetCookie === 'function') {
    return response.headers.getSetCookie();
  }
  if (typeof response.headers?.raw === 'function') {
    const raw = response.headers.raw();
    if (raw['set-cookie']) return raw['set-cookie'];
  }
  const single = response.headers?.get?.('set-cookie');
  return single ? [single] : [];
};

const mergeCookies = (existing, newSetCookies) => {
  const map = new Map();
  for (const part of String(existing || '')
    .split('; ')
    .filter(Boolean)) {
    const [name] = part.split('=');
    if (name) map.set(name.trim(), part.trim());
  }
  for (const sc of newSetCookies) {
    const nameValue = sc.split(';')[0]?.trim();
    if (nameValue) {
      const [name] = nameValue.split('=');
      if (name) map.set(name.trim(), nameValue);
    }
  }
  return Array.from(map.values()).join('; ');
};

const extractLoginActionUrl = html =>
  html.match(/action="(https:\/\/ris\.mmrad\.cl[^"]*login%2Flogin[^"]*)"/)?.[1] ?? null;

const extractSearchActionUrl = html =>
  html.match(/action="(https:\/\/ris\.mmrad\.cl[^"]*examenportlet[^"]*)"/)?.[1] ?? null;

const normalizeMmradUrl = rawUrl => {
  if (!rawUrl) return null;
  let normalized = String(rawUrl).trim();
  const windowOpen = normalized.match(/window\.open\(['"]([^'"]+)['"]/i);
  if (windowOpen?.[1]) normalized = windowOpen[1];
  try {
    const url = new URL(normalized, MMRAD_BASE_URL);
    if (url.origin !== MMRAD_BASE_URL || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
};

const fetchWithHeaders = async (url, options = {}, redirects = 0) => {
  const safeUrl = normalizeMmradUrl(url);
  if (!safeUrl) throw new Error('Destino MMRAD no permitido');
  const response = await fetch(safeUrl, {
    ...options,
    redirect: 'manual',
    signal: options.signal ?? AbortSignal.timeout(MMRAD_FETCH_TIMEOUT_MS),
    headers: { 'User-Agent': USER_AGENT, ...(options.headers || {}) },
  });
  if (options.redirect === 'manual' || ![301, 302, 303, 307, 308].includes(response.status)) {
    return response;
  }
  const location = response.headers.get('location');
  if (!location || redirects >= 5) throw new Error('Redirección MMRAD no válida');
  const nextUrl = new URL(location, safeUrl).href;
  /** @type {Record<string, any>} */
  const nextOptions = { ...options };
  const method = String(options.method || 'GET').toUpperCase();
  if (
    (response.status === 303 && method !== 'HEAD') ||
    ([301, 302].includes(response.status) && method === 'POST')
  ) {
    nextOptions.method = 'GET';
    delete nextOptions.body;
    const headers = { ...(options.headers || {}) };
    delete headers['Content-Type'];
    delete headers['content-type'];
    nextOptions.headers = headers;
  }
  return fetchWithHeaders(nextUrl, nextOptions, redirects + 1);
};

const decodeResponseHtml = async (response, encoding = 'utf-8') => {
  if (typeof response.arrayBuffer === 'function') {
    const buffer = await response.arrayBuffer();
    if (encoding === 'auto') {
      const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
      if (/charset\s*=\s*(?:iso-8859-1|latin1|windows-1252)/i.test(contentType)) {
        return new TextDecoder('latin1').decode(buffer);
      }
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      } catch {
        return new TextDecoder('latin1').decode(buffer);
      }
    }
    return new TextDecoder(encoding).decode(buffer);
  }
  return response.text();
};

const loginToMMRAD = async signal => {
  const { username, password } = getCredentials();
  let cookies = '';

  const follow = async (initialUrl, initialOptions = {}) => {
    let url = initialUrl;
    let options = initialOptions;
    for (let redirects = 0; ; redirects += 1) {
      const response = await fetchWithHeaders(url, {
        ...options,
        redirect: 'manual',
        signal,
        headers: { ...(options.headers || {}), Cookie: cookies },
      });
      cookies = mergeCookies(cookies, collectSetCookies(response));
      if (response.status >= 400) throw new Error('No se pudo iniciar sesión en MMRAD.');
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get('location');
      if (!location || redirects >= 5) throw new Error('Redirección MMRAD no válida');
      const nextUrl = normalizeMmradUrl(new URL(location, url).href);
      if (!nextUrl) throw new Error('Destino MMRAD no permitido');
      url = nextUrl;
      const method = (options.method || 'GET').toUpperCase();
      if (
        (response.status === 303 && method !== 'HEAD') ||
        ([301, 302].includes(response.status) && method === 'POST')
      ) {
        options = { method: 'GET' };
      }
    }
  };

  const step1 = await follow(`${MMRAD_BASE_URL}/web/guest/home`);
  const step1Html = await step1.text();
  const loginActionUrl = extractLoginActionUrl(step1Html);
  if (!loginActionUrl) {
    return { cookies, searchActionUrl: extractSearchActionUrl(step1Html) };
  }

  const step2 = await follow(loginActionUrl, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookies },
    body: new URLSearchParams({
      _58_login: username,
      _58_password: password,
      _58_redirect: '/web/guest/home',
      _58_rememberMe: 'false',
    }).toString(),
  });
  const dashboardHtml = await step2.text();
  if (dashboardHtml.includes('_58_login')) throw new Error('No se pudo iniciar sesión en MMRAD.');
  return { cookies, searchActionUrl: extractSearchActionUrl(dashboardHtml) };
};

const isLoggedInRisPage = html =>
  !String(html || '').includes('_58_login') && /name="[^"]*idpaciente"/.test(String(html || ''));

let reusable;

const forgetMMRADSession = () => {
  reusable = undefined;
};

const withMMRADSession = async (work, signal, login = loginToMMRAD) => {
  const kept = reusable && Date.now() - reusable.at < SESSION_REUSE_MS ? reusable : undefined;
  if (kept) {
    try {
      return await work(kept.login);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (reusable === kept) reusable = undefined;
    }
  }
  const fresh = await login(signal);
  const result = await work(fresh);
  if (fresh.searchActionUrl) reusable = { login: fresh, at: Date.now() };
  return result;
};

module.exports = {
  BoundedResponseTooLargeError,
  MMRAD_BASE_URL,
  collectSetCookies,
  decodeResponseHtml,
  fetchWithHeaders,
  forgetMMRADSession,
  isLoggedInRisPage,
  loginToMMRAD,
  normalizeMmradUrl,
  readBoundedResponse,
  readResponseWithinLimit,
  withMMRADSession,
};
