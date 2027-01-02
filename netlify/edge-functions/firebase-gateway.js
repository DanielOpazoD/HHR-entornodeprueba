import { networkDecision, normalizeAddress } from './network-access.js';

const firebase = 'https://southamerica-west1-hhr-pruebas.cloudfunctions.net';
const control = firebase + '/deviceAccessSantiago';
const prefix = '/api/hhr-firebase/';
const project = 'hhr-pruebas';
const encoder = new TextEncoder();
const deny = () =>
  new Response('Acceso denegado.', {
    status: 403,
    headers: { 'Cache-Control': 'private, no-store' },
  });

async function sign(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const bytes = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
}

async function queryPolicy(env, ip, payload, authorization = '') {
  const body = JSON.stringify({
    scope: 'gateway',
    timestamp: Date.now(),
    ip,
    payload,
    authorization,
  });
  const signature = await sign(env.secret, body);
  const result = await fetch(control, {
    method: 'POST',
    redirect: 'error',
    body,
    headers: { 'Content-Type': 'application/json', 'X-HHR-Signature': signature },
    signal: AbortSignal.timeout(12000),
  });
  if (!result.ok) throw new Error();
  return result.json();
}

const servicePaths = {
  firestore:
    /^\/(?:google\.firestore\.v1\.Firestore\/(?:Listen|Write)\/channel|v1\/projects\/hhr-pruebas\/databases\/\(default\)\/documents(?:\/[^?#]+|:(?:batchGet|commit|runQuery|runAggregationQuery|beginTransaction|rollback))?)$/,
  storage: /^\/v0\/b\/hhr-pruebas\.(?:appspot\.com|firebasestorage\.app)\/o(?:\/[^/?#]+)?$/,
  functions: /^\/[A-Za-z][a-zA-Z0-9]*(?:\/[A-Za-z0-9_-]+)*$/,
};

function getTarget(service, path, search) {
  if (!Object.hasOwn(servicePaths, service) || !servicePaths[service].test(path)) throw new Error();
  const host =
    service === 'functions'
      ? firebase
      : 'https://' + (service === 'storage' ? 'firebasestorage' : 'firestore') + '.googleapis.com';
  const target = new URL(host + path + search);
  if (
    target.pathname !== path ||
    target.searchParams.has('token') ||
    target.searchParams.has('$httpHeaders') ||
    target.searchParams.has('access_token') ||
    target.searchParams.has('$req')
  )
    throw new Error();
  if (
    path.endsWith('/channel') &&
    target.searchParams.get('database') !== 'projects/' + project + '/databases/(default)'
  )
    throw new Error();
  return target;
}

function copyHeaders(request) {
  const headers = new Headers();
  for (const name of [
    'authorization',
    'content-type',
    'accept',
    'x-firebase-appcheck',
    'x-firebase-gmpid',
    'x-firebase-storage-version',
    'x-goog-api-client',
    'x-goog-upload-protocol',
    'x-goog-upload-command',
    'x-goog-upload-offset',
    'x-goog-upload-header-content-type',
    'x-goog-upload-header-content-length',
    'range',
  ]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

async function signFunction(env, ip, request, path, headers, body) {
  const timestamp = String(Date.now());
  const name = path.split('/')[1];
  if (name === 'deviceAccessSantiago') throw new Error();
  const data = body
    ? btoa(Array.from(new Uint8Array(body), b => String.fromCharCode(b)).join(''))
    : '';
  const message = JSON.stringify([
    name,
    request.method,
    timestamp,
    ip,
    headers.get('authorization') ?? '',
    data,
  ]);
  headers.set('X-HHR-Timestamp', timestamp);
  headers.set('X-HHR-IP', ip);
  headers.set('X-HHR-Gateway', await sign(env.secret, message));
  headers.set('Origin', env.origin);
}

async function channelProof(secret, ip, target, session) {
  const hash = await sign(secret, JSON.stringify([target.pathname, session]));
  const value = await sign(secret, JSON.stringify([target.pathname, session, ip]));
  return { name: '__Host-hhr-' + hash.slice(0, 24), value };
}

async function authorizeData(env, ip, service, target, headers, body, request) {
  const channel = service === 'firestore' && target.pathname.endsWith('/channel');
  let auth = headers.get('authorization');
  let form;
  if (channel && body) {
    form = new URLSearchParams(new TextDecoder().decode(body));
    const embedded = form.get('headers');
    if (embedded) {
      const match = /^Authorization:Bearer ([^\s]+)$/im.exec(embedded);
      if (!match || auth || form.getAll('headers').length !== 1) throw new Error();
      auth = 'Bearer ' + match[1];
    }
  }
  // WebChannel authenticates its opening handshake. Every continuation still
  // goes through the network gate, including polling, writes and termination.
  if (!auth && channel && target.searchParams.get('SID') && !form?.has('headers')) {
    const session = target.searchParams.get('gsessionid');
    if (!session) throw new Error();
    const { name, value } = await channelProof(env.secret, ip, target, session);
    const cookies = request.headers.get('cookie')?.split(/;\s*/) ?? [];
    if (!cookies.includes(name + '=' + value)) throw new Error();
    return body;
  }
  if (!auth) throw new Error();
  const authorization = auth.replace(/^Firebase /, 'Bearer ');
  const result = await queryPolicy(env, ip, { action: 'credential', service }, authorization);
  if (typeof result.idToken !== 'string' || !result.idToken) throw new Error();
  if (form?.has('headers')) {
    form.set(
      'headers',
      form
        .get('headers')
        .replace(/^Authorization:Bearer [^\s]+/im, 'Authorization:Bearer ' + result.idToken)
    );
    return encoder.encode(form.toString());
  }
  headers.set('authorization', (service === 'storage' ? 'Firebase ' : 'Bearer ') + result.idToken);
  return body;
}

async function proxy(request, env, flags, ip, url) {
  const path = url.pathname.slice(prefix.length);
  const service = path.split('/')[0];
  const target = getTarget(service, path.slice(service.length), url.search);
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(request.method)) return deny();
  if (request.headers.get('origin') && request.headers.get('origin') !== env.origin) return deny();
  if (request.headers.get('sec-fetch-site') === 'cross-site') return deny();
  const headers = copyHeaders(request);
  let body = request.body ? await request.arrayBuffer() : undefined;
  if (service === 'functions') {
    await signFunction(env, ip, request, target.pathname, headers, body);
  } else if (flags[service]) {
    body = await authorizeData(env, ip, service, target, headers, body, request);
  }
  const result = await fetch(target, { method: request.method, headers, body, redirect: 'error' });
  const responseHeaders = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  const session = result.headers.get('x-http-session-id');
  if (
    service === 'firestore' &&
    flags.firestore &&
    target.pathname.endsWith('/channel') &&
    result.ok &&
    session &&
    !target.searchParams.has('SID')
  ) {
    const { name, value } = await channelProof(env.secret, ip, target, session);
    responseHeaders.append(
      'Set-Cookie',
      name + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=3600'
    );
  }
  for (const name of [
    'content-type',
    'content-range',
    'x-http-session-id',
    'x-goog-upload-status',
    'x-goog-upload-size-received',
  ]) {
    const value = result.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  if (service === 'storage') {
    // Keep the managed transport token-free even before enforcement and after rollback.
    responseHeaders.set('Content-Security-Policy', "default-src 'none'; sandbox");
    responseHeaders.set('Content-Disposition', 'attachment');
    if (
      result.body &&
      result.headers.get('content-type')?.includes('application/json') &&
      !(request.method === 'GET' && target.searchParams.get('alt') === 'media' && result.ok)
    ) {
      const data = JSON.parse(await result.text(), (key, value) =>
        key === 'downloadTokens' || key === 'firebaseStorageDownloadTokens' ? undefined : value
      );
      return Response.json(data, { status: result.status, headers: responseHeaders });
    }
  }
  return new Response(result.body, { status: result.status, headers: responseHeaders });
}

export async function managedAccess(request, context, env) {
  try {
    const ip = normalizeAddress(context.ip);
    const url = new URL(request.url);
    if (!env.secret || env.secret.length < 32 || url.origin !== env.origin || !ip) return deny();
    const flags = await queryPolicy(env, ip, { action: 'status' });
    const route = url.pathname.startsWith(prefix);
    const service = route ? url.pathname.slice(prefix.length).split('/')[0] : null;
    if (
      !['site', 'device', 'functions', 'firestore', 'storage'].every(
        key => typeof flags[key] === 'boolean'
      )
    )
      return deny();
    if (
      (flags.site || (route && flags[service])) &&
      networkDecision(ip, 'enforce', env.allowedIps) !== 'allow'
    )
      return deny();
    if (url.pathname === prefix + 'status' && request.method === 'GET') {
      return Response.json(
        { device: flags.device },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
    if (route) return await proxy(request, env, flags, ip, url);
    return context.next();
  } catch {
    return deny();
  }
}
