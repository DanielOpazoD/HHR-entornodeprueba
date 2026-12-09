/**
 * `meta.fieldWrites`: which edit wrote each field of the day. Only the server writes it, with
 * every patch, whole-day save and Rayen batch, naming only the fields that write changed:
 * - `fields[path]`: the day revision that last wrote the field and a digest of the value it
 *   stored (`digest` is null for `*`, a write of the whole day);
 * - `writes[revision]`: the edit (`mutationId`), the computer (`clientId`) and, for a patch or
 *   whole-day save, the signed-in account (`uid`) behind each revision a field still names;
 * - `revision`: the day revision this map was last brought up to date with, and `fenced` when that
 *   write ran under the Rayen clinical fence (the rules then keep clients out of `beds` and
 *   `bedTypeOverrides`: `preservesServerOwnedClinicalState`);
 * - `incompleteThrough`: the newest revision whose changes the map may miss. A writer that leaves
 *   the map as it was is found by the next write that keeps the map: a server write (a restore)
 *   left the map below the day's revision, or a direct client write left a `lastUpdated` that is
 *   not the stamp a server write puts in `meta.updatedAt`;
 * - `outsideBedsIncompleteThrough`: the same for a direct client write between two fenced writes,
 *   which can only have changed day fields outside the bed tree (handoff texts, staffing).
 * A queued edit replayed after a lost answer tells by it which fields its own earlier edit wrote
 * and which another computer wrote after the base it saw (src/services/storage/sync/
 * fieldWriteAttribution.ts reads it, with the same digest), and the server answers by it a resent
 * request whose edit is still stored (`isStillWrittenBy`). An entry at or before the mark that
 * covers its path, or whose digest no longer matches the stored value, never credits a field.
 */
const MAX_FIELD_WRITES = 300;

/**
 * @typedef {{ revision: number, digest?: string | null }} FieldWriteEntry
 * @typedef {{
 *   mutationId: string | null,
 *   clientId: string | null,
 *   uid?: string,
 * }} FieldWriteAuthor
 * @typedef {{
 *   revision: number,
 *   fenced?: boolean,
 *   fields: Record<string, FieldWriteEntry>,
 *   writes: Record<string, FieldWriteAuthor>,
 *   incompleteThrough?: number,
 *   outsideBedsIncompleteThrough?: number,
 * }} FieldWritesMap
 */

/**
 * @param {unknown} value
 * @returns {value is JsonRecord}
 */
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {unknown} value
 * @returns {value is { toMillis: () => number, seconds: number, nanoseconds: number }}
 */
const isTimestampLike = value =>
  value !== null &&
  typeof value === 'object' &&
  'toMillis' in value &&
  typeof (/** @type {{ toMillis?: unknown }} */ (value).toMillis) === 'function';

/**
 * A stored value as one text: map keys sorted, an absent value as null, a timestamp by instant.
 *
 * @param {unknown} value
 * @returns {string}
 */
const canonicalValue = value => {
  if (value === undefined || value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(',')}]`;
  if (value instanceof Date) {
    const millis = value.getTime();
    return JSON.stringify(
      `@${Math.floor(millis / 1000)}.${(((millis % 1000) + 1000) % 1000) * 1e6}`
    );
  }
  if (isTimestampLike(value)) return JSON.stringify(`@${value.seconds}.${value.nanoseconds}`);
  if (typeof value === 'object') {
    const obj = /** @type {JsonRecord} */ (value);
    return `{${Object.keys(obj)
      .filter(key => obj[key] !== undefined)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonicalValue(obj[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

/**
 * A 53-bit digest of the stored value (cyrb53), in base 36. Not a security measure.
 *
 * @param {unknown} value
 * @returns {string}
 */
const fieldValueDigest = value => {
  const text = canonicalValue(value);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
};

/**
 * @param {unknown} record
 * @param {string} path
 * @returns {unknown}
 */
const readValueAtPath = (record, path) =>
  String(path)
    .split('.')
    .reduce(
      /**
       * @param {unknown} current
       * @param {string} segment
       * @returns {unknown}
       */
      (current, segment) =>
        current !== null && typeof current === 'object'
          ? /** @type {JsonRecord} */ (current)[segment]
          : undefined,
      record
    );

/** A requested path the request leaves out: unlike `null`, it asks for no stored field at all. */
const ABSENT = Symbol('absent path');

/**
 * @param {unknown} record
 * @param {string} path
 * @returns {boolean}
 */
const hasPath = (record, path) => {
  const segments = String(path).split('.');
  /** @type {unknown} */
  let current = record;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, segment))
      return false;
    current = /** @type {JsonRecord} */ (current)[segment];
  }
  return true;
};

/**
 * What a whole-day request asks for at each of `paths`: its value, or ABSENT when it omits it.
 *
 * @param {unknown} record
 * @param {string[]} paths
 * @returns {JsonRecord}
 */
const requestedValues = (record, paths) =>
  Object.fromEntries(
    paths.map(path => [path, hasPath(record, path) ? readValueAtPath(record, path) : ABSENT])
  );

/**
 * @param {unknown} entry
 * @returns {entry is FieldWriteEntry}
 */
const isEntry = entry =>
  isPlainObject(entry) &&
  typeof entry.revision === 'number' &&
  Number.isSafeInteger(entry.revision) &&
  entry.revision >= 0;

/**
 * @param {unknown} value
 * @returns {number | undefined}
 */
const revisionOf = value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/**
 * A stored stamp as one comparable value: a timestamp to the nanosecond, or its text.
 *
 * @param {unknown} value
 * @returns {string | undefined}
 */
const stampOf = value => {
  if (typeof value === 'string') return value;
  return isTimestampLike(value) ? `${value.seconds}.${value.nanoseconds}` : undefined;
};

/**
 * A map of fields to compare key by key; a timestamp or a date is one value.
 *
 * @param {unknown} value
 * @returns {value is JsonRecord}
 */
const isFieldMap = value =>
  isPlainObject(value) && !(value instanceof Date) && !isTimestampLike(value);

/**
 * The fields a whole-day write changes, as the shortest paths whose stored values differ (a list
 * is one value). The day's version fields (`meta`, `lastUpdated`) are not fields.
 *
 * @param {JsonRecord | null | undefined} before
 * @param {JsonRecord | null | undefined} after
 * @param {string} [prefix]
 * @returns {string[]}
 */
const changedFieldPaths = (before, after, prefix = '') =>
  [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])].flatMap(key => {
    if (!prefix && (key === 'meta' || key === 'lastUpdated')) return [];
    const path = prefix ? `${prefix}.${key}` : key;
    const left = before?.[key];
    const right = after?.[key];
    if (isFieldMap(left) && isFieldMap(right)) return changedFieldPaths(left, right, path);
    return canonicalValue(left) === canonicalValue(right) ? [] : [path];
  });

/**
 * The map after a write of `paths` (`*`: the whole day) that produced `revision` of `record` over
 * `previousDay`, the day as stored before it. A written path replaces its own entry and the
 * entries below it; an entry above it still names the rest of that object. Past
 * MAX_FIELD_WRITES the oldest entries go: a field without an entry is decided as before the map.
 *
 * @param {{
 *   previousDay: JsonRecord | null | undefined,
 *   paths: string[],
 *   record: JsonRecord,
 *   revision: number,
 *   mutationId?: string | null,
 *   clientId?: string | null,
 *   uid?: string | null,
 *   fenced?: boolean,
 * }} params
 * @returns {FieldWritesMap}
 */
const nextFieldWrites = ({
  previousDay,
  paths,
  record,
  revision,
  mutationId,
  clientId,
  uid,
  fenced = false,
}) => {
  const written = paths.includes('*') ? ['*'] : [...new Set(paths)];
  const previousMeta = isPlainObject(previousDay?.meta) ? previousDay.meta : undefined;
  const previous = isPlainObject(previousMeta?.fieldWrites) ? previousMeta.fieldWrites : {};
  const before = isPlainObject(previous.fields) && !written.includes('*') ? previous.fields : {};
  const previousRevision = revisionOf(previousMeta?.revision) ?? 0;
  const recorded = Object.keys(before).length > 0;
  const serverMissed = recorded && revisionOf(previous.revision) !== previousRevision;
  const clientMissed =
    recorded &&
    (!stampOf(previousDay?.lastUpdated) ||
      stampOf(previousDay?.lastUpdated) !== stampOf(previousMeta?.updatedAt));
  const bedsFenced = fenced && previous.fenced === true;
  const incompleteThrough =
    serverMissed || (clientMissed && !bedsFenced)
      ? previousRevision
      : revisionOf(previous.incompleteThrough);
  const outsideBedsIncompleteThrough = clientMissed
    ? previousRevision
    : revisionOf(previous.outsideBedsIncompleteThrough);
  const kept = Object.entries(before)
    .filter(
      /** @returns {pair is [string, FieldWriteEntry]} */
      pair =>
        isEntry(pair[1]) &&
        !written.some(next => pair[0] === next || pair[0].startsWith(`${next}.`))
    )
    .sort(([, left], [, right]) => right.revision - left.revision);
  /** @type {Record<string, FieldWriteEntry>} */
  const fields = Object.fromEntries(
    /** @type {Array<[string, FieldWriteEntry]>} */ ([
      ...written.map(path => [
        path,
        { revision, digest: path === '*' ? null : fieldValueDigest(readValueAtPath(record, path)) },
      ]),
      ...kept,
    ]).slice(0, MAX_FIELD_WRITES)
  );
  const previousWrites = isPlainObject(previous.writes) ? previous.writes : {};
  /** @type {Record<string, FieldWriteAuthor>} */
  const writes = Object.fromEntries(
    [...new Set(Object.values(fields).map(entry => String(entry.revision)))].map(key => [
      key,
      key === String(revision)
        ? { mutationId: mutationId || null, clientId: clientId || null, ...(uid ? { uid } : {}) }
        : /** @type {FieldWriteAuthor} */ (
            previousWrites[key] || { mutationId: null, clientId: null }
          ),
    ])
  );
  return {
    revision,
    ...(fenced ? { fenced: true } : {}),
    fields,
    writes,
    ...(incompleteThrough === undefined ? {} : { incompleteThrough }),
    ...(outsideBedsIncompleteThrough === undefined ? {} : { outsideBedsIncompleteThrough }),
  };
};

/**
 * @param {string} path
 * @returns {boolean}
 */
const isBedTreePath = path => /^(beds|bedTypeOverrides)(\.|$)/.test(path);

/**
 * What a later write must not have touched: a field's whole bed (its patient, crib included).
 *
 * @param {string} path
 * @returns {string}
 */
const scopeOf = path => /^beds\.[^.]+/.exec(path)?.[0] ?? path;

/**
 * Whether the stored `day` already holds exactly `values` (path to the value the request writes)
 * as the edit `mutationId` of account `uid` (and computer `clientId`, when the entry names one)
 * wrote them, read as the replay reads the map (fieldWriteAttribution.ts, `isLastWrittenBy`): the
 * map is at the day's revision and the day's last write was a server write; for each path, its
 * entry names a write by this edit and account, is newer than any change the map may miss, its
 * digest is both the stored value's and the requested value's, the field is stored exactly when
 * the request has it (absent, `null` and empty differ: `requestedValues`), and no entry newer than it touches
 * the path's bed (any field of it: the patient may have changed) or, outside the beds, the path
 * itself (a whole-day write leaves no other entry). No paths, or `*`, never tells.
 *
 * @param {JsonRecord | null | undefined} day
 * @param {unknown} values
 * @param {{ mutationId?: string | null, uid?: string | null, clientId?: string | null }} [options]
 * @returns {boolean}
 */
const isStillWrittenBy = (day, values, { mutationId, uid, clientId } = {}) => {
  const valueMap = isPlainObject(values) ? values : null;
  const paths = valueMap ? Object.keys(valueMap) : [];
  const meta = isPlainObject(day?.meta) ? day.meta : {};
  const map = isPlainObject(meta.fieldWrites) ? meta.fieldWrites : {};
  const fields = isPlainObject(map.fields) ? map.fields : {};
  const writes = isPlainObject(map.writes) ? map.writes : {};
  const revision = revisionOf(meta.revision);
  const stamp = stampOf(day?.lastUpdated);
  if (
    !valueMap ||
    !mutationId ||
    !uid ||
    paths.length === 0 ||
    revision === undefined ||
    revisionOf(map.revision) !== revision ||
    stamp === undefined ||
    stamp !== stampOf(meta.updatedAt)
  )
    return false;
  const incompleteThrough = revisionOf(map.incompleteThrough) ?? -1;
  const outsideBedsIncompleteThrough = revisionOf(map.outsideBedsIncompleteThrough) ?? -1;
  return paths.every(path => {
    const entry = fields[path];
    if (!isEntry(entry)) return false;
    const writer = writes[String(entry.revision)];
    if (!isPlainObject(writer)) return false;
    const scope = scopeOf(path);
    const newer = Object.entries(fields).some(
      ([other, otherEntry]) =>
        (other === scope || other.startsWith(`${scope}.`) || scope.startsWith(`${other}.`)) &&
        isEntry(otherEntry) &&
        otherEntry.revision > entry.revision
    );
    return (
      !newer &&
      writer.mutationId === mutationId &&
      writer.uid === uid &&
      (writer.clientId === null || writer.clientId === undefined || writer.clientId === clientId) &&
      entry.revision > incompleteThrough &&
      (isBedTreePath(path) || entry.revision > outsideBedsIncompleteThrough) &&
      entry.digest === fieldValueDigest(readValueAtPath(day, path)) &&
      // The digest reads an absent field as null; the request must also keep its presence.
      hasPath(day, path) === (valueMap[path] !== ABSENT) &&
      entry.digest === fieldValueDigest(valueMap[path] === ABSENT ? undefined : valueMap[path])
    );
  });
};

/**
 * The map after a server write of the whole `record` whose meta names its revision: the fields it
 * changed from `previousDay`, `mutationId` (none: no edit of anyone's) and no computer.
 * `policySnapshot` is the Rayen import policy read in the same transaction.
 *
 * @param {JsonRecord} record
 * @param {JsonRecord | null | undefined} previousDay
 * @param {{
 *   mutationId?: string | null,
 *   policySnapshot?: FirestoreDocumentSnapshotLike | null,
 * }} [options]
 * @returns {FieldWritesMap}
 */
const wholeRecordFieldWrites = (record, previousDay, { mutationId = null, policySnapshot } = {}) =>
  nextFieldWrites({
    previousDay,
    paths: changedFieldPaths(previousDay, record),
    record,
    revision: /** @type {{ revision: number }} */ (record.meta).revision,
    mutationId,
    clientId: null,
    uid: null,
    fenced: Boolean(
      policySnapshot && policySnapshot.exists && policySnapshot.data()?.schemaVersion === 2
    ),
  });

module.exports = {
  MAX_FIELD_WRITES,
  changedFieldPaths,
  fieldValueDigest,
  isStillWrittenBy,
  nextFieldWrites,
  requestedValues,
  wholeRecordFieldWrites,
};
