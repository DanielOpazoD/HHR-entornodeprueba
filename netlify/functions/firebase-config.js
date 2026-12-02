const decodeBase64 = value => {
  if (!value) return '';
  try {
    const normalized = String(value)
      .trim()
      .replace(/\s+/g, '')
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(value.length / 4) * 4, '=');

    return Buffer.from(normalized, 'base64').toString('utf-8');
  } catch (error) {
    console.warn('Unable to decode base64 Firebase key', error);
    return '';
  }
};

const resolveAppCheckProvider = value => {
  const normalized = String(value || '')
    .trim()
    .toLowerCase();
  if (normalized === 'recaptcha-enterprise') return 'recaptcha-enterprise';
  if (normalized === 'recaptcha-v3') return 'recaptcha-v3';
  return '';
};

const buildConfig = () => {
  const base64Key = process.env.VITE_FIREBASE_API_KEY_B64;
  const plainKey = process.env.VITE_FIREBASE_API_KEY;
  const apiKey = base64Key ? decodeBase64(base64Key) : plainKey || '';
  const appCheckSiteKey = String(
    process.env.FIREBASE_APP_CHECK_SITE_KEY || process.env.VITE_FIREBASE_APP_CHECK_SITE_KEY || ''
  ).trim();
  const appCheckProvider = resolveAppCheckProvider(
    process.env.FIREBASE_APP_CHECK_PROVIDER || process.env.VITE_FIREBASE_APP_CHECK_PROVIDER
  );

  return {
    apiKey,
    authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN || '',
    projectId: process.env.VITE_FIREBASE_PROJECT_ID || '',
    storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET || '',
    messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
    appId: process.env.VITE_FIREBASE_APP_ID || '',
    ...(appCheckSiteKey ? { appCheckSiteKey } : {}),
    ...(appCheckSiteKey && appCheckProvider ? { appCheckProvider } : {}),
  };
};

const getMissingFields = config =>
  ['apiKey', 'projectId', 'appId'].filter(field => !String(config[field] || '').trim());

export const handler = async () => {
  const config = buildConfig();
  const missingFields = getMissingFields(config);

  if (missingFields.length > 0) {
    return {
      statusCode: 500,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      },
      body: JSON.stringify({
        message: `Missing Firebase configuration fields: ${missingFields.join(', ')}.`,
        missingFields,
      }),
    };
  }

  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'application/json',
      // Browser revalidates cheaply against Netlify Edge CDN (5 min fresh, 24 h SWR),
      // eliminating 1.2s Lambda cold starts on clean workstations while deploys purge edge cache.
      'Cache-Control': 'no-cache',
      'CDN-Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
      'Netlify-CDN-Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    },
    body: JSON.stringify(config),
  };
};
