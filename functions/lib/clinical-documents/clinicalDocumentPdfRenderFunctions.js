const { HttpsError } = require('firebase-functions/v2/https');
const { canRenderClinicalDocumentPdfRole } = require('../auth/rolePredicates');
const { resolveCallerRole } = require('../auth/authEmailUtils');
const { createSlidingRateLimiter } = require('../http/santiagoHttpBoundary');
const { createSantiagoCallable } = require('../runtime/santiagoCallable');

const MAX_HTML_LENGTH = 650_000;
const MAX_PAGE_SUBREQUESTS = 50;
const PDF_RENDER_RATE_LIMIT_PER_MINUTE = 15;
const IGNORED_OBSERVATION_PROTOCOLS = new Set(['data:', 'blob:', 'about:']);
const ALLOWED_HTTPS_ORIGINS = new Set([
  'https://hhr-hospitalizados.app',
  'https://testinghhr.netlify.app',
  'https://hhr-pruebas.web.app',
  'https://hhr-pruebas.firebaseapp.com',
  'https://firebasestorage.googleapis.com',
  'https://storage.googleapis.com',
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
]);
const ALLOWED_NETLIFY_PREVIEW_HOST_RE = /^deploy-preview-[1-9]\d*--testinghhr\.netlify\.app$/;
const MAX_OBSERVED_ORIGIN_ENTRIES = 25;
const PDF_BROWSER_VIEWPORT = {
  deviceScaleFactor: 1,
  hasTouch: false,
  height: 1080,
  isLandscape: true,
  isMobile: false,
  width: 1920,
};

/**
 * @typedef {{
 *   url?: () => string;
 *   resourceType?: () => string;
 *   abort?: (errorCode?: string) => unknown;
 *   continue?: () => unknown;
 * }} PuppeteerRequestLike
 */

/**
 * @param {unknown} value
 * @param {string} fieldName
 */
const assertString = (value, fieldName) => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpsError('invalid-argument', `Missing required field: ${fieldName}`);
  }
  return value;
};

/**
 * @param {CallableContextLike | undefined} context
 * @param {ResolveRoleForEmailFn} resolveRoleForEmail
 */
const assertRenderAccess = async (context, resolveRoleForEmail) => {
  if (!context?.auth) {
    throw new HttpsError('unauthenticated', 'User must be authenticated.');
  }

  const role = await resolveCallerRole(context, resolveRoleForEmail);
  if (!canRenderClinicalDocumentPdfRole(role)) {
    throw new HttpsError(
      'permission-denied',
      'Insufficient permissions to render clinical documents.'
    );
  }
};

/** @param {string} html */
const sanitizeHtmlPayload = html => {
  if (html.length > MAX_HTML_LENGTH) {
    throw new HttpsError('invalid-argument', 'HTML payload exceeds max size.');
  }
  if (/<script[\s>]/i.test(html) || /javascript:/i.test(html)) {
    throw new HttpsError('invalid-argument', 'Unsupported HTML payload.');
  }
  return html;
};

/** @template T @param {{ default?: T } & T} moduleValue @returns {T} */
const resolveChromiumDependency = moduleValue => moduleValue?.default || moduleValue;

/**
 * Classifies an observed Puppeteer request URL to its origin only so logs never
 * contain credentials, Storage object paths (which may carry patient RUTs),
 * query tokens, or fragments.
 * @param {unknown} rawUrl
 */
const isAllowedPdfRenderRequestUrl = rawUrl => {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === 'about:') return rawUrl === 'about:blank';
  if (parsed.protocol === 'blob:') return true;
  if (parsed.protocol === 'data:') {
    return /^data:(?:image\/(?:png|jpeg|jpg|gif|webp|bmp)|font\/|text\/css)/i.test(rawUrl);
  }
  if (parsed.protocol !== 'https:') return false;
  if (ALLOWED_HTTPS_ORIGINS.has(parsed.origin)) return true;
  return ALLOWED_NETLIFY_PREVIEW_HOST_RE.test(parsed.hostname) && !parsed.port;
};

/** @param {unknown} rawUrl */
const classifyObservedRequestOrigin = rawUrl => {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return '(unparseable)';
  }
  if (IGNORED_OBSERVATION_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    return parsed.origin;
  }
  return `${parsed.protocol}//(opaque)`;
};

const createExternalRequestObserver = () => {
  /** @type {Map<string, { origin: string; resourceType: string; count: number }>} */
  const observed = new Map();
  let totalCount = 0;
  let truncated = false;

  /** @param {PuppeteerRequestLike | null | undefined} request */
  const onRequest = request => {
    try {
      const rawUrl = typeof request?.url === 'function' ? request.url() : '';
      const origin = classifyObservedRequestOrigin(rawUrl);
      if (!origin) return;
      const resourceType =
        typeof request?.resourceType === 'function'
          ? String(request.resourceType() || 'other')
          : 'other';

      totalCount += 1;
      const key = `${origin}|${resourceType}`;
      const existing = observed.get(key);
      if (existing) {
        existing.count += 1;
      } else if (observed.size < MAX_OBSERVED_ORIGIN_ENTRIES) {
        observed.set(key, { origin, resourceType, count: 1 });
      } else {
        truncated = true;
      }
    } catch {
      // Observation mode is strictly passive and must never interrupt PDF rendering.
    }
  };

  const flush = () => {
    if (totalCount === 0) return;
    console.info('[clinical-pdf-render] observed external page requests', {
      totalCount,
      truncated,
      requests: Array.from(observed.values()),
    });
  };

  return { onRequest, flush };
};

const loadPuppeteerDependencies = () => {
  try {
    const chromiumModule = require('@sparticuz/chromium');
    const chromium = resolveChromiumDependency(chromiumModule);
    const puppeteer = require('puppeteer-core');
    return { chromium, puppeteer };
  } catch {
    throw new HttpsError(
      'failed-precondition',
      'PDF render dependencies are not installed in functions runtime.'
    );
  }
};

/**
 * @param {string} html
 * @param {typeof loadPuppeteerDependencies} [loadDependencies]
 */
const renderPdfFromHtml = async (html, loadDependencies = loadPuppeteerDependencies) => {
  const { chromium, puppeteer } = loadDependencies();
  const executablePath = await chromium.executablePath();
  const headless = 'shell';

  const browser = await puppeteer.launch({
    args: await puppeteer.defaultArgs({ args: chromium.args, headless }),
    defaultViewport: PDF_BROWSER_VIEWPORT,
    executablePath,
    headless,
  });

  let detachRequestObserver = () => {};
  const observer = createExternalRequestObserver();
  let subrequestCount = 0;

  /** @param {PuppeteerRequestLike | null | undefined} request */
  const handleRequest = request => {
    observer.onRequest(request);
    if (typeof request?.abort !== 'function' || typeof request?.continue !== 'function') {
      return;
    }
    subrequestCount += 1;
    if (subrequestCount > MAX_PAGE_SUBREQUESTS) {
      void Promise.resolve(request.abort('blockedbyclient')).catch(() => {});
      return;
    }
    try {
      const rawUrl = typeof request.url === 'function' ? request.url() : '';
      if (isAllowedPdfRenderRequestUrl(rawUrl)) {
        void Promise.resolve(request.continue()).catch(() => {});
      } else {
        void Promise.resolve(request.abort('blockedbyclient')).catch(() => {});
      }
    } catch {
      void Promise.resolve(request.abort('blockedbyclient')).catch(() => {});
    }
  };

  try {
    const page = await browser.newPage();
    // Clinical document HTML is static print markup; disabling JS blocks event-handler execution
    // (e.g. img onerror/svg onload) inside the headless Chromium instance.
    await page.setJavaScriptEnabled(false);
    // Block SSRF, file:// reads, and untrusted origins while observing external request origins.
    if (typeof page.setRequestInterception === 'function') {
      await page.setRequestInterception(true);
    }
    if (typeof page.on === 'function') {
      page.on('request', handleRequest);
      if (typeof page.off === 'function') {
        detachRequestObserver = () => {
          page.off?.('request', handleRequest);
        };
      }
    }
    await page.setContent(html, {
      waitUntil: ['domcontentloaded', 'networkidle0'],
      timeout: 30_000,
    });
    const pdfBuffer = await page.pdf({
      printBackground: true,
      preferCSSPageSize: true,
      format: 'letter',
      margin: {
        top: '0mm',
        right: '0mm',
        bottom: '0mm',
        left: '0mm',
      },
    });

    return Buffer.from(pdfBuffer);
  } finally {
    try {
      detachRequestObserver();
    } catch {
      // Ignore listener teardown errors during browser cleanup.
    }
    observer.flush();
    await browser.close();
  }
};

/**
 * @param {{
 *   resolveRoleForEmail: ResolveRoleForEmailFn;
 *   renderPdfFromHtmlOverride?: ((html: string) => Promise<Buffer>) | undefined;
 * }} deps
 */
const createClinicalDocumentPdfRenderFunctions = ({
  resolveRoleForEmail,
  renderPdfFromHtmlOverride = undefined,
}) => {
  const isRenderRateLimited = createSlidingRateLimiter(PDF_RENDER_RATE_LIMIT_PER_MINUTE);

  /**
   * @param {Record<string, unknown> | null | undefined} data
   * @param {CallableContextLike | undefined} context
   */
  const renderHandler = async (data, context) => {
    await assertRenderAccess(context, resolveRoleForEmail);
    const callerKey = context?.auth?.uid || context?.auth?.token?.email || 'anonymous';
    if (isRenderRateLimited(callerKey)) {
      throw new HttpsError(
        'resource-exhausted',
        'Demasiadas generaciones de PDF en poco tiempo. Espera un momento.'
      );
    }

    const rawHtml = assertString(data?.html, 'html');
    const sanitizedHtml = sanitizeHtmlPayload(rawHtml);
    const pdfBuffer = await (renderPdfFromHtmlOverride || renderPdfFromHtml)(sanitizedHtml);

    return {
      contentBase64: pdfBuffer.toString('base64'),
      mimeType: 'application/pdf',
    };
  };

  return {
    renderClinicalDocumentPdfFromHtmlSantiago: createSantiagoCallable(renderHandler, {
      memory: '1GiB',
      cpu: 1,
      concurrency: 1,
      maxInstances: 10,
      timeoutSeconds: 120,
    }),
  };
};

module.exports = {
  classifyObservedRequestOrigin,
  createClinicalDocumentPdfRenderFunctions,
  isAllowedPdfRenderRequestUrl,
  renderPdfFromHtml,
  resolveChromiumDependency,
};
