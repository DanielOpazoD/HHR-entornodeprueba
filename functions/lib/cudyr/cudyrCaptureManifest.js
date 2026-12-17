const { HttpsError } = require('firebase-functions/v2/https');
const { isDeepStrictEqual } = require('node:util');

/** Sibling parts share a manifest read in the same transaction as the receipt. */
const writeCaptureManifest = (transaction, ref, snapshot, payload, ids) => {
  const { part, ...manifest } = payload.capture;
  const existing = snapshot.exists ? snapshot.data() : null;
  if (existing && !isDeepStrictEqual(existing.manifest, manifest))
    throw new HttpsError('already-exists', 'Conflicting CUDYR capture manifest.');
  const parts = existing?.parts || {};
  if (parts[part] && !isDeepStrictEqual(parts[part], ids))
    throw new HttpsError('already-exists', 'Conflicting CUDYR capture part.');
  const otherIds = new Set(
    Object.entries(parts)
      .filter(([index]) => Number(index) !== part)
      .flatMap(([, values]) => values)
  );
  if (ids.some(id => otherIds.has(id)))
    throw new HttpsError('already-exists', 'Observation already belongs to another capture part.');
  if (parts[part]) return;
  const value = { manifest, censusDate: payload.authorityDate, parts: { ...parts, [part]: ids } };
  if (existing) transaction.update(ref, value);
  else transaction.create(ref, value);
};
module.exports = { writeCaptureManifest };
