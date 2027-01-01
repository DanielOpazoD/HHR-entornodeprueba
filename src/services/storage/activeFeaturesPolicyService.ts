/**
 * Firestore persistence and live subscription for hospital active-feature promotion stages
 * (`hospitals/{hospitalId}/settings/activeFeatures`).
 */
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { SETTINGS_DOCS, getSettingsDocPath } from '@/constants/firestorePaths';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import type { FirestoreServiceRuntimePort } from '@/services/storage/firestore/firestoreServiceRuntime';
import { subscribeToFirestoreDocument } from '@/services/storage/firestore/firestoreDocumentStore';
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

const getPolicyDocRef = (runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime) =>
  doc(runtime.getDb(), getSettingsDocPath(SETTINGS_DOCS.ACTIVE_FEATURES));

export const createActiveFeaturesPolicyService = (
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
) => ({
  async save(features: ActiveFeatureStages, adminUid: string): Promise<ActiveFeaturesPolicy> {
    if (!adminUid) {
      throw new Error('Se requiere una sesión de administrador verificada.');
    }
    const ref = getPolicyDocRef(runtime);
    const existing = await getDoc(ref);
    const currentRevision =
      existing.exists() && Number.isInteger(existing.data()?.revision)
        ? Number(existing.data()?.revision)
        : 0;
    const nextRevision = currentRevision + 1;
    const normalized = normalizeActiveFeaturesPolicy({
      schemaVersion: ACTIVE_FEATURES_POLICY_SCHEMA_VERSION,
      revision: nextRevision,
      features,
    });
    await setDoc(ref, {
      schemaVersion: ACTIVE_FEATURES_POLICY_SCHEMA_VERSION,
      revision: nextRevision,
      features: normalized.features,
      updatedAt: serverTimestamp(),
      updatedByUid: adminUid,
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
    return subscribeToFirestoreDocument({
      runtime,
      resolveRef: getPolicyDocRef,
      onData: data => {
        const applied = applyActiveFeaturesPolicySnapshot(normalizeActiveFeaturesPolicy(data));
        callback?.(applied);
      },
      onError: () => {
        // Preserve the last validated cached snapshot on transient network/permission hiccups.
        callback?.(getActiveFeaturesPolicySnapshot());
      },
    });
  },
});

const defaultService = createActiveFeaturesPolicyService();

export const saveActiveFeaturesPolicy = (
  features: ActiveFeatureStages,
  adminUid: string
): Promise<ActiveFeaturesPolicy> => defaultService.save(features, adminUid);

export const subscribeToActiveFeaturesPolicy = (
  callback?: (policy: ActiveFeaturesPolicy) => void
): (() => void) => defaultService.subscribe(callback);
