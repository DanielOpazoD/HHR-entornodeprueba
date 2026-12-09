const crypto = require('node:crypto');

const DEFAULT_SIGNED_URL_TTL_MS = 15 * 60 * 1000;
const DEFAULT_STORAGE_EMULATOR_HOST = '127.0.0.1:9199';

const trimOptional = (value, maxLength = 255) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, maxLength) : undefined;

const buildFirebaseStorageTokenUrl = ({ origin, bucketName, storagePath, token }) =>
  `${origin}/v0/b/${encodeURIComponent(bucketName)}/o/${encodeURIComponent(
    storagePath
  )}?alt=media&token=${encodeURIComponent(token)}`;

const readFirstDownloadToken = metadata => {
  const tokenValue = metadata?.metadata?.firebaseStorageDownloadTokens;
  return (
    String(tokenValue || '')
      .split(',')
      .map(part => part.trim())
      .find(Boolean) || ''
  );
};

/**
 * Resolves a temporary or emulator-compatible download URL for a Cloud Storage object:
 * - In Firebase Storage emulator (`FUNCTIONS_EMULATOR=true` or `FIREBASE_STORAGE_EMULATOR_HOST`):
 *   builds `http://<emulatorHost>/v0/b/<bucket>/o/<path>?alt=media&token=<token>`.
 * - In production: mints a short-lived signed URL (default 15 minutes) so devices never receive
 *   permanent download tokens.
 * - For test doubles without `getSignedUrl` outside the emulator: optional metadata-token fallback.
 *
 * @param {any} storage
 * @param {string | null | undefined} storagePath
 * @param {{
 *   ttlMs?: number,
 *   ensureEmulatorToken?: boolean,
 *   fallbackToMetadataWithoutSignedUrl?: boolean,
 *   onSignError?: (error: unknown) => void,
 *   onMetadataError?: (error: unknown) => void,
 * }} [options]
 */
const resolveStorageDownloadUrl = async (
  storage,
  storagePath,
  {
    ttlMs = DEFAULT_SIGNED_URL_TTL_MS,
    ensureEmulatorToken = false,
    fallbackToMetadataWithoutSignedUrl = false,
    onSignError,
    onMetadataError,
  } = {}
) => {
  if (!storagePath) return null;
  const bucket = storage.bucket();
  const file = bucket.file(storagePath);
  const emulatorHost = trimOptional(process.env.FIREBASE_STORAGE_EMULATOR_HOST, 255);
  const isEmulator = process.env.FUNCTIONS_EMULATOR === 'true' || Boolean(emulatorHost);

  if (isEmulator) {
    try {
      const normalizedHost = (emulatorHost || DEFAULT_STORAGE_EMULATOR_HOST)
        .replace(/^https?:\/\//, '')
        .replace(/\/$/, '');
      const [metadata = {}] = await file.getMetadata();
      let token = readFirstDownloadToken(metadata);
      if (!token && ensureEmulatorToken && typeof file.setMetadata === 'function') {
        token = crypto.randomUUID();
        await file.setMetadata({
          metadata: {
            ...(metadata.metadata || {}),
            firebaseStorageDownloadTokens: token,
          },
        });
      }
      const bucketName = bucket.name || metadata?.bucket;
      if (token && bucketName) {
        return buildFirebaseStorageTokenUrl({
          origin: `http://${normalizedHost}`,
          bucketName,
          storagePath,
          token,
        });
      }
    } catch (error) {
      onMetadataError?.(error);
    }
    return null;
  }

  if (typeof file.getSignedUrl === 'function') {
    try {
      const [signedUrl] = await file.getSignedUrl({
        action: 'read',
        expires: Date.now() + ttlMs,
      });
      return signedUrl;
    } catch (error) {
      onSignError?.(error);
      return null;
    }
  }

  if (fallbackToMetadataWithoutSignedUrl) {
    try {
      const [metadata = {}] = await file.getMetadata();
      const token = readFirstDownloadToken(metadata);
      const bucketName = bucket.name || metadata?.bucket;
      if (token && bucketName) {
        return buildFirebaseStorageTokenUrl({
          origin: 'https://firebasestorage.googleapis.com',
          bucketName,
          storagePath,
          token,
        });
      }
    } catch (error) {
      onMetadataError?.(error);
    }
  }

  return null;
};

module.exports = {
  buildFirebaseStorageTokenUrl,
  resolveStorageDownloadUrl,
};
