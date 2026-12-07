import { getSettingsDocPath, SETTINGS_DOCS } from '@/constants/firestorePaths';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { getVisibleAppModules, isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { isE2ELocalOnlySyncForced } from '@/shared/runtime/e2eRuntime';
import type { UserRole } from '@/types/authRoleTypes';
import { transferPaperworkPacks } from './catalog';
import {
  resolveTransferPaperworkFieldRule,
  type TransferPaperworkConfiguration,
  type TransferPaperworkDocumentConfiguration,
  type TransferPaperworkFieldRule,
} from './configuration';

interface TransferPaperworkPolicyActor {
  authorized: boolean;
  role?: UserRole;
  uid?: string;
}

export interface TransferPaperworkPolicySnapshot {
  policy: TransferPaperworkConfiguration;
  revision: number;
}

interface StoredDocumentPolicy {
  hidden: string[];
  fixed: Record<string, string>;
}

type StoredDestinations = Record<string, Record<string, StoredDocumentPolicy>>;

export const EMPTY_TRANSFER_PAPERWORK_POLICY: TransferPaperworkPolicySnapshot = {
  policy: {},
  revision: 0,
};

export class TransferPaperworkPolicyConflictError extends Error {
  override name = 'TransferPaperworkPolicyConflictError';

  constructor() {
    super('La configuración cambió en otra sesión. Vuelve a cargarla antes de guardar.');
  }
}

const malformedPolicy = () =>
  new Error('La configuración de formularios contiene campos inválidos.');

const asMap = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw malformedPolicy();
  return Object.fromEntries(Object.entries(value));
};

const documentFieldRules = (packId: string, documentId: string, rules: unknown) => {
  const document = transferPaperworkPacks
    .find(pack => pack.id === packId)
    ?.documents.find(item => item.id === documentId);
  if (!document) throw malformedPolicy();

  return Object.entries(asMap(rules)).map(([key, candidate]) => {
    const field = document.fields.find(item => item.key === key);
    const rule = field && resolveTransferPaperworkFieldRule(field, candidate);
    if (!rule) throw malformedPolicy();
    return [key, rule] as const;
  });
};

// Storing hidden and fixed fields separately lets Firestore Rules validate all field names and
// permits a value only for a small, explicit set of institutional fields.
export const encodeTransferPaperworkPolicy = (
  policy: TransferPaperworkConfiguration
): StoredDestinations =>
  Object.fromEntries(
    Object.entries(policy).map(([packId, documents]) => {
      if (!transferPaperworkPacks.some(pack => pack.id === packId)) throw malformedPolicy();
      return [
        packId,
        Object.fromEntries(
          Object.entries(documents).map(([documentId, rules]) => {
            const fields = documentFieldRules(packId, documentId, rules);
            const hidden = fields.flatMap(([key, rule]) => (rule.mode === 'hidden' ? [key] : []));
            const fixed = Object.fromEntries(
              fields.flatMap(([key, rule]) => (rule.mode === 'fixed' ? [[key, rule.value]] : []))
            );
            return [documentId, { hidden, fixed }];
          })
        ),
      ];
    })
  );

export const decodeTransferPaperworkPolicy = (value: unknown): TransferPaperworkPolicySnapshot => {
  if (value === undefined) return EMPTY_TRANSFER_PAPERWORK_POLICY;
  const entry = asMap(value);
  const revision = entry.revision;
  if (
    entry.schemaVersion !== 1 ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  ) {
    throw malformedPolicy();
  }
  const policy: Record<string, Record<string, TransferPaperworkDocumentConfiguration>> = {};
  for (const [packId, documents] of Object.entries(asMap(entry.destinations))) {
    if (!transferPaperworkPacks.some(pack => pack.id === packId)) throw malformedPolicy();
    const packPolicies: Record<string, TransferPaperworkDocumentConfiguration> = {};
    for (const [documentId, stored] of Object.entries(asMap(documents))) {
      const { hidden, fixed } = asMap(stored);
      if (!Array.isArray(hidden) || hidden.some(key => typeof key !== 'string'))
        throw malformedPolicy();
      const fixedFields = asMap(fixed);
      const rules: Record<string, TransferPaperworkFieldRule> = Object.fromEntries(
        Object.entries(fixedFields).map(([key, value]) => {
          if (typeof value !== 'string') throw malformedPolicy();
          return [key, { mode: 'fixed', value }];
        })
      );
      for (const key of new Set<string>(hidden)) {
        if (Object.hasOwn(rules, key)) throw malformedPolicy();
        Object.defineProperty(rules, key, { value: { mode: 'hidden' }, enumerable: true });
      }
      packPolicies[documentId] = Object.fromEntries(documentFieldRules(packId, documentId, rules));
    }
    policy[packId] = packPolicies;
  }
  return { policy, revision };
};

const mayRead = (actor: TransferPaperworkPolicyActor): boolean =>
  actor.authorized && Boolean(actor.uid) && getVisibleAppModules(actor.role).includes('CENSUS');

const isSyntheticStoreEnabled = (): boolean =>
  typeof window !== 'undefined' &&
  ['127.0.0.1', 'localhost'].includes(window.location.hostname) &&
  isE2ELocalOnlySyncForced();

const pilotKey = (hospitalId: string) => `hhr-synthetic-transfer-paperwork-policy:${hospitalId}`;
const pilotChangedEvent = 'hhr-synthetic-transfer-paperwork-policy-changed';

const readPilotPolicy = (hospitalId: string): TransferPaperworkPolicySnapshot => {
  const stored = window.localStorage.getItem(pilotKey(hospitalId));
  return decodeTransferPaperworkPolicy(stored === null ? undefined : JSON.parse(stored));
};

const compareRevision = (current: TransferPaperworkPolicySnapshot, expected: number): void => {
  if (current.revision !== expected) throw new TransferPaperworkPolicyConflictError();
};

const loadStore = async () => {
  const [firestore, { defaultFirestoreServiceRuntime: runtime }] = await Promise.all([
    import('firebase/firestore'),
    import('@/services/storage/firestore/firestoreServiceRuntime'),
  ]);
  await runtime.ready;
  return { ...firestore, db: runtime.getDb() };
};

export const subscribeTransferPaperworkPolicy = (
  hospitalId: string,
  actor: TransferPaperworkPolicyActor,
  next: (snapshot: TransferPaperworkPolicySnapshot) => void,
  error: (error: unknown) => void
): (() => void) => {
  if (!mayRead(actor)) {
    error(new Error('No tienes acceso a la configuración de formularios.'));
    return () => undefined;
  }
  const session = guardAuthoringSession();
  if (isSyntheticStoreEnabled()) {
    const publish = () => {
      if (!session.isCurrent()) return;
      try {
        next(readPilotPolicy(hospitalId));
      } catch (cause) {
        error(cause);
      }
    };
    const storageChanged = ({ key }: StorageEvent) => {
      if (key === pilotKey(hospitalId) || key === null) publish();
    };
    window.addEventListener('storage', storageChanged);
    window.addEventListener(pilotChangedEvent, publish);
    publish();
    return () => {
      window.removeEventListener('storage', storageChanged);
      window.removeEventListener(pilotChangedEvent, publish);
    };
  }

  let active = true;
  let unsubscribe = () => {};
  const canPublish = () => active && session.isCurrent();
  const reportError = (cause: unknown) => {
    if (canPublish()) error(cause);
  };

  void loadStore()
    .then(({ db, doc, onSnapshot }) => {
      if (!canPublish()) return;
      const ref = doc(db, getSettingsDocPath(SETTINGS_DOCS.TRANSFER_PAPERWORK_POLICY, hospitalId));
      unsubscribe = onSnapshot(
        ref,
        { includeMetadataChanges: true },
        snapshot => {
          if (!canPublish() || snapshot.metadata.hasPendingWrites) return;
          if (snapshot.metadata.fromCache) {
            if (snapshot.exists()) {
              try {
                next(decodeTransferPaperworkPolicy(snapshot.data()));
              } catch (cause) {
                reportError(cause);
              }
              return;
            }
            if (typeof navigator !== 'undefined' && !navigator.onLine) {
              reportError(new Error('Sin conexión para cargar la configuración de traslados.'));
            }
            return;
          }
          try {
            next(decodeTransferPaperworkPolicy(snapshot.data()));
          } catch (cause) {
            reportError(cause);
          }
        },
        reportError
      );
    })
    .catch(reportError);

  return () => {
    active = false;
    unsubscribe();
  };
};

export const saveTransferPaperworkPolicy = async (
  hospitalId: string,
  actor: TransferPaperworkPolicyActor,
  policy: TransferPaperworkConfiguration,
  expectedRevision: number
): Promise<TransferPaperworkPolicySnapshot> => {
  if (!mayRead(actor) || !isAdminAppRole(actor.role)) {
    throw new Error('Solo una persona administradora puede guardar esta configuración.');
  }
  const session = guardAuthoringSession();
  session.check();
  const destinations = encodeTransferPaperworkPolicy(policy);
  const revision = expectedRevision + 1;
  const entry = {
    schemaVersion: 1,
    validationVersion: 2,
    validationId: crypto.randomUUID(),
    revision,
    destinations,
    updatedByUid: actor.uid,
  };
  const published = decodeTransferPaperworkPolicy(entry);

  if (isSyntheticStoreEnabled()) {
    const saveLocal = () => {
      session.check();
      compareRevision(readPilotPolicy(hospitalId), expectedRevision);
      window.localStorage.setItem(
        pilotKey(hospitalId),
        JSON.stringify({ ...entry, updatedAt: new Date().toISOString() })
      );
      window.dispatchEvent(new Event(pilotChangedEvent));
      return published;
    };
    const locks = window.navigator.locks;
    return locks ? locks.request(pilotKey(hospitalId), saveLocal) : saveLocal();
  }

  const { db, doc, setDoc, runTransaction, serverTimestamp } = await loadStore();
  session.check();
  const ref = doc(db, getSettingsDocPath(SETTINGS_DOCS.TRANSFER_PAPERWORK_POLICY, hospitalId));
  // Validate immutable packs in separate requests. The subscribed root changes only after
  // every pack exists, so a failed/stale publication cannot leak a partial policy to census.
  await Promise.all(
    transferPaperworkPacks.map(pack => {
      session.check();
      return setDoc(doc(ref, 'versions', entry.validationId, 'destinations', pack.id), {
        schemaVersion: 1,
        revision,
        documents: destinations[pack.id] ?? {},
        updatedAt: serverTimestamp(),
        updatedByUid: actor.uid,
      });
    })
  );
  session.check();
  await runTransaction(db, async transaction => {
    session.check();
    const current = await transaction.get(ref);
    session.check();
    compareRevision(decodeTransferPaperworkPolicy(current.data()), expectedRevision);
    transaction.set(ref, { ...entry, updatedAt: serverTimestamp() });
  });
  session.check();
  return published;
};
