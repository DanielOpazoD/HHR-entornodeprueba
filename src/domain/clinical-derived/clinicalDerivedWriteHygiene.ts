import { isPlainObject } from '@/utils/recordGuards';
/**
 * Client write hygiene for split days (D3 and D9 of
 * phase 1a clinical-derived split). Only the server writes the marker and the
 * moved fields of a split day, so a client never writes them from its local copy:
 *
 * - the stored day owns the marker: a create never carries one (the create rule denies it) and an
 *   update leaves it exactly as stored;
 * - on a day that carries a marker the stored day also owns `meta` (direct writes never lower the
 *   revision) and, per `clinicalEpisodeId`, the moved fields (the embedded copy of an episode not
 *   split yet is kept, never deleted).
 *
 * Used by the conflict auto-merge (stored = the remote record) and by the direct writes that read
 * the remote in their transaction (stored = the snapshot data, or undefined when the day does not
 * exist). Without a marker on either side the same object is returned: unmarked days are a no-op.
 * The overlay is not imported, so eager write paths do not pull it in.
 */
import {
  CLINICAL_DERIVED_LAYOUT_FIELD,
  CLINICAL_DERIVED_MOVED_FIELDS,
} from '@/constants/clinicalDerived';
import {
  buildClinicalEpisodeKey,
  normalizeClinicalEpisodeId,
  resolveClinicalEpisodeAdmissionDate,
} from '@/domain/clinical-episode/clinicalEpisode';
import type { PatientEpisodeContract } from '@/domain/clinical-episode/clinicalEpisodeContracts';

type PlainObject = Record<string, unknown>;

interface Holder {
  bedId: string;
  target: 'bed' | 'clinicalCrib';
  holder: PlainObject;
}

const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

// Only arrays and plain objects are copied; a Timestamp or any other instance is shared as is.
const clonePlain = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(clonePlain);
  if (!isPlainObject(value)) return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clonePlain(item)]));
};

/**
 * True when a day carries the marker key, whatever its value (`null` included): the rules' notion
 * (`'clinicalDerivedLayout' in resource.data`), so a direct write never changes a stored key.
 * Reads follow `readClinicalDerivedLayout` in clinicalDerivedContract.ts instead.
 */
export const carriesClinicalDerivedLayout = (record: unknown): boolean =>
  isPlainObject(record) && record[CLINICAL_DERIVED_LAYOUT_FIELD] !== undefined;

const explicitEpisodeIdOf = (holder: PlainObject): string =>
  normalizeClinicalEpisodeId(
    typeof holder.clinicalEpisodeId === 'string' ? holder.clinicalEpisodeId : undefined
  );

// In-memory deterministic key for historical holders saved without a `clinicalEpisodeId`.
// Never persisted: only matches an id-less stored holder to its local copy (whether still id-less
// or freshly backfilled with an accredited `ep_*` id during save preparation).
const deterministicUnaccreditedKey = (holder: PlainObject): string => {
  const patient = holder as PatientEpisodeContract;
  const episodeKey = buildClinicalEpisodeKey(
    String(patient.rut || patient.patientName || '').trim(),
    resolveClinicalEpisodeAdmissionDate(patient),
    patient.admissionTime
  );
  if (!episodeKey || episodeKey === 'sin-rut__sin-ingreso') {
    return '';
  }
  return `unaccredited:${episodeKey.toLowerCase()}`;
};

interface StoredHolder extends Holder {
  episodeId: string;
  unaccreditedKey: string;
}

const holdersOf = (record: PlainObject): StoredHolder[] =>
  Object.entries(isPlainObject(record.beds) ? record.beds : {}).flatMap(([bedId, bed]) => {
    if (!isPlainObject(bed)) return [];
    const holders: StoredHolder[] = [
      {
        bedId,
        target: 'bed',
        holder: bed,
        episodeId: explicitEpisodeIdOf(bed),
        unaccreditedKey: deterministicUnaccreditedKey(bed),
      },
    ];
    if (isPlainObject(bed.clinicalCrib)) {
      const crib = bed.clinicalCrib;
      holders.push({
        bedId,
        target: 'clinicalCrib',
        holder: crib,
        episodeId: explicitEpisodeIdOf(crib),
        unaccreditedKey: deterministicUnaccreditedKey(crib),
      });
    }
    return holders;
  });

const sameSlotOf = (
  stored: StoredHolder[],
  local: Omit<Holder, 'holder'>
): StoredHolder | undefined =>
  stored.find(candidate => candidate.bedId === local.bedId && candidate.target === local.target);

/**
 * The stored holder of the same episode, wherever it is (a crib<->bed move keeps the id). Blocked
 * holders are not active (as in clinicalDerivedContract.ts) and only match a blocked holder in
 * their own slot; a key stored more than once only matches its own slot; no key, no match.
 */
const findStoredHolder = (stored: StoredHolder[], local: Holder): PlainObject | undefined => {
  const sameSlot = sameSlotOf(stored, local);
  if (local.holder.isBlocked) return sameSlot?.holder.isBlocked ? sameSlot.holder : undefined;

  const localEpisodeId = explicitEpisodeIdOf(local.holder);
  if (localEpisodeId) {
    const exactMatches = stored.filter(
      candidate => !candidate.holder.isBlocked && candidate.episodeId === localEpisodeId
    );
    if (exactMatches.length === 1) return exactMatches[0]?.holder;
    if (exactMatches.length > 1)
      return exactMatches.find(candidate => candidate === sameSlot)?.holder;
  }

  const localUnaccreditedKey = deterministicUnaccreditedKey(local.holder);
  if (!localUnaccreditedKey) return undefined;
  const unaccreditedMatches = stored.filter(
    candidate =>
      !candidate.holder.isBlocked &&
      !candidate.episodeId &&
      candidate.unaccreditedKey === localUnaccreditedKey
  );
  if (unaccreditedMatches.length === 1) return unaccreditedMatches[0]?.holder;
  return unaccreditedMatches.find(candidate => candidate === sameSlot)?.holder;
};

const withStoredMovedFields = (
  holder: PlainObject,
  storedHolder: PlainObject | undefined
): PlainObject => {
  const next: PlainObject = { ...holder };
  CLINICAL_DERIVED_MOVED_FIELDS.forEach(field => {
    // Deleted, never set to undefined: sanitizeForFirestore would write that as null.
    delete next[field];
    if (storedHolder && storedHolder[field] !== undefined) {
      next[field] = clonePlain(storedHolder[field]);
    }
  });
  return next;
};

/**
 * `record` as a client may write it over `stored`: the stored marker (none when the day does not
 * exist or is unmarked) and, on a marked stored day, the stored `meta` and moved fields.
 */
export const adoptStoredClinicalDerivedState = <T extends object>(
  record: T,
  stored: unknown
): T => {
  const source = record as PlainObject;
  if (!carriesClinicalDerivedLayout(stored)) {
    if (!hasOwn(source, CLINICAL_DERIVED_LAYOUT_FIELD)) return record;
    const stripped: PlainObject = { ...source };
    delete stripped[CLINICAL_DERIVED_LAYOUT_FIELD];
    return stripped as T;
  }

  const storedDay = stored as PlainObject;
  const next: PlainObject = {
    ...source,
    [CLINICAL_DERIVED_LAYOUT_FIELD]: clonePlain(storedDay[CLINICAL_DERIVED_LAYOUT_FIELD]),
  };
  if (storedDay.meta !== undefined) next.meta = clonePlain(storedDay.meta);
  else delete next.meta;

  if (isPlainObject(source.beds)) {
    const storedHolders = holdersOf(storedDay);
    const beds: PlainObject = {};
    Object.entries(source.beds).forEach(([bedId, bed]) => {
      if (!isPlainObject(bed)) {
        beds[bedId] = bed;
        return;
      }
      const nextBed = withStoredMovedFields(
        bed,
        findStoredHolder(storedHolders, { bedId, target: 'bed', holder: bed })
      );
      if (isPlainObject(bed.clinicalCrib)) {
        nextBed.clinicalCrib = withStoredMovedFields(
          bed.clinicalCrib,
          findStoredHolder(storedHolders, {
            bedId,
            target: 'clinicalCrib',
            holder: bed.clinicalCrib,
          })
        );
      }
      beds[bedId] = nextBed;
    });
    next.beds = beds;
  }
  return next as T;
};
