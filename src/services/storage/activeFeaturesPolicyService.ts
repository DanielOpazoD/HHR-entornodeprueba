/**
 * Firestore persistence and live subscription for hospital active-feature promotion stages
 * (`hospitals/{hospitalId}/settings/activeFeatures`).
 */
import { doc, onSnapshot, runTransaction, serverTimestamp } from 'firebase/firestore';
import { SETTINGS_DOCS, getSettingsDocPath } from '@/constants/firestorePaths';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import type { FirestoreServiceRuntimePort } from '@/services/storage/firestore/firestoreServiceRuntime';
import { isE2ELocalOnlySyncForced } from '@/shared/runtime/e2eRuntime';
import {
  ACTIVE_FEATURES_POLICY_SCHEMA_VERSION,
  normalizeActiveFeaturesPolicy,
  type ActiveFeatureStages,
  type ActiveFeaturesPolicy,
} from '@/shared/access/activeFeaturesPolicy';
import {
  applyActiveFeaturesPolicySnapshot,
  getActiveFeaturesPolicySnapshot,
} from './activeFeaturesStore';

export class ActiveFeaturesConflictError extends Error {
  override name = 'ActiveFeaturesConflictError';

  constructor() {
    super(
      'La configuración de funciones activas cambió en otra sesión. Revisa los cambios antes de guardar.'
    );
  }
}

const getPolicyDocRef = (runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime) =>
  doc(runtime.getDb(), getSettingsDocPath(SETTINGS_DOCS.ACTIVE_FEATURES));

export const createActiveFeaturesPolicyService = (
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
) => ({
  async save(
    features: ActiveFeatureStages,
    adminUid: string,
    expectedRevision: number
  ): Promise<ActiveFeaturesPolicy> {
    if (!adminUid) {
      throw new Error('Se requiere una sesión de administrador verificada.');
    }
    const db = runtime.getDb();
    const ref = getPolicyDocRef(runtime);
    const normalized = await runTransaction(db, async tx => {
      const existing = await tx.get(ref);
      const currentRevision =
        existing.exists() && Number.isInteger(existing.data()?.revision)
          ? Number(existing.data()?.revision)
          : 0;
      if (currentRevision !== expectedRevision) {
        applyActiveFeaturesPolicySnapshot(
          normalizeActiveFeaturesPolicy(existing.exists() ? existing.data() : undefined)
        );
        throw new ActiveFeaturesConflictError();
      }
      const nextRevision = expectedRevision + 1;
      const nextPolicy = normalizeActiveFeaturesPolicy({
        schemaVersion: ACTIVE_FEATURES_POLICY_SCHEMA_VERSION,
        revision: nextRevision,
        features,
      });
      tx.set(ref, {
        schemaVersion: ACTIVE_FEATURES_POLICY_SCHEMA_VERSION,
        revision: nextRevision,
        features: nextPolicy.features,
        updatedAt: serverTimestamp(),
        updatedByUid: adminUid,
      });
      return nextPolicy;
    });
    return applyActiveFeaturesPolicySnapshot({
      ...normalized,
      updatedAt: new Date().toISOString(),
    });
  },
  subscribe(callback?: (policy: ActiveFeaturesPolicy) => void): () => void {
    if (isE2ELocalOnlySyncForced()) {
      callback?.(getActiveFeaturesPolicySnapshot());
      return () => {};
    }
    let active = true;
    let unsubscribeSnapshot = () => {};

    void Promise.resolve(runtime.ready)
      .then(() => {
        if (!active) return;
        unsubscribeSnapshot = onSnapshot(
          getPolicyDocRef(runtime),
          snapshot => {
            if (!active) return;
            // Ignore empty cold-cache snapshots while offline so cached hospital stages survive.
            if (!snapshot.exists() && snapshot.metadata.fromCache) {
              callback?.(getActiveFeaturesPolicySnapshot());
              return;
            }
            const applied = applyActiveFeaturesPolicySnapshot(
              normalizeActiveFeaturesPolicy(snapshot.exists() ? snapshot.data() : undefined)
            );
            callback?.(applied);
          },
          () => {
            if (!active) return;
            // Preserve the last validated cached snapshot on transient network/permission hiccups.
            callback?.(getActiveFeaturesPolicySnapshot());
          }
        );
      })
      .catch(() => {
        if (active) callback?.(getActiveFeaturesPolicySnapshot());
      });

    return () => {
      active = false;
      unsubscribeSnapshot();
    };
  },
});

const defaultService = createActiveFeaturesPolicyService();

export const saveActiveFeaturesPolicy = (
  features: ActiveFeatureStages,
  adminUid: string,
  expectedRevision: number
): Promise<ActiveFeaturesPolicy> => defaultService.save(features, adminUid, expectedRevision);

export const subscribeToActiveFeaturesPolicy = (
  callback?: (policy: ActiveFeaturesPolicy) => void
): (() => void) => defaultService.subscribe(callback);
