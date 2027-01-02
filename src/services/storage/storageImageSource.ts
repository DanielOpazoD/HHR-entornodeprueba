import { usesFirebaseGateway } from '@/services/firebase-runtime/firebaseGateway';

export type StorageImageKind = 'user-avatars' | 'reminders';
const buckets = new Set(['hhr-pruebas.appspot.com', 'hhr-pruebas.firebasestorage.app']);

// A version refreshes a replaced image at the same path. It grants no access.
export const storageImageReference = (bucket: string, path: string, version: string) =>
  'gs://' +
  bucket +
  '/' +
  path.split('/').map(encodeURIComponent).join('/') +
  '?v=' +
  encodeURIComponent(version);

export function resolveStorageImage(source: string, kind: StorageImageKind) {
  if (
    !source ||
    source.startsWith('blob:') ||
    source.startsWith('data:image/') ||
    /^\/avatars\/[\w-]+\.svg$/.test(source)
  )
    return { direct: source };
  if (!usesFirebaseGateway() && !source.startsWith('gs:')) return { direct: source };
  try {
    const url = new URL(source);
    if (url.username || url.password || url.port) return null;
    let bucket: string;
    let path: string;
    if (url.protocol === 'gs:') {
      bucket = url.hostname;
      path = decodeURIComponent(url.pathname.slice(1));
    } else {
      // Extract only the object name. Never request a legacy token-bearing URL.
      const legacy = url.origin === 'https://firebasestorage.googleapis.com';
      const proxy = url.protocol === 'https:' && url.origin === location.origin;
      if (!legacy && !proxy) return null;
      const match = (
        legacy
          ? /^\/v0\/b\/([^/]+)\/o\/([^/]+)$/
          : /^\/api\/hhr-firebase\/storage\/v0\/b\/([^/]+)\/o\/([^/]+)$/
      ).exec(url.pathname);
      if (!match?.[1] || !match[2]) return null;
      bucket = match[1];
      path = decodeURIComponent(match[2]);
    }
    if (
      !buckets.has(bucket) ||
      !path.startsWith(kind + '/') ||
      path.split('/').some(part => !part || part === '.' || part === '..' || /[\\?#]/.test(part))
    )
      return null;
    return { bucket, path, version: url.searchParams.get('v') ?? '' };
  } catch {
    return null;
  }
}

// Remove legacy download credentials before copying records to local state or editing them.
export function normalizeStorageImage(source: string, kind: StorageImageKind) {
  const image = resolveStorageImage(source, kind);
  if (!image) return '';
  return image.path ? storageImageReference(image.bucket, image.path, image.version) : image.direct;
}

export async function readImage(bucket: string, path: string): Promise<Blob> {
  const [{ defaultStorageRuntime }, { ref, getBlob }] = await Promise.all([
    import('@/services/firebase-runtime/storageRuntime'),
    import('firebase/storage'),
  ]);
  const storage = await defaultStorageRuntime.getStorage();
  const object = ref(storage, path);
  if (object.bucket !== bucket || object.fullPath !== path) throw new Error();
  // The SDK slices ranged downloads without preserving the MIME type. Storage
  // rules already bound these objects. Check the intact blob before displaying it.
  const blob = await getBlob(object);
  if (
    !/^image\/(png|jpeg|webp|gif|heic|heif)$/i.test(blob.type) ||
    blob.size === 0 ||
    blob.size >= 5 * 1024 * 1024
  )
    throw new Error();
  return blob;
}
