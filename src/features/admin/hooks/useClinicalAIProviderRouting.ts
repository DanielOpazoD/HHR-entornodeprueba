import { useCallback, useEffect, useState } from 'react';
import { getSettingsPath } from '@/constants/firestorePaths';
import { firestoreDb, type IDatabaseProvider } from '@/services/storage/firestore';
import {
  createDefaultClinicalAIProviderRoutingDocument,
  normalizeClinicalAIProviderRoutingDocument,
  type ClinicalAIProviderRoutingDocument,
} from '@/features/admin/domain/clinicalAIProviderRouting';

const CLINICAL_AI_PROVIDER_ROUTING_DOC_ID = 'aiProviderRouting';

type ClinicalAIProviderRoutingRepository = Pick<
  IDatabaseProvider,
  'getDoc' | 'setDoc' | 'subscribeDoc'
>;

const getRoutingCollectionPath = (): string => getSettingsPath();

const saveClinicalAIProviderRouting = async ({
  routing,
  updatedByEmail,
  repository = firestoreDb,
}: {
  routing: ClinicalAIProviderRoutingDocument;
  updatedByEmail?: string | null;
  repository?: ClinicalAIProviderRoutingRepository;
}): Promise<void> => {
  await repository.setDoc<ClinicalAIProviderRoutingDocument>(
    getRoutingCollectionPath(),
    CLINICAL_AI_PROVIDER_ROUTING_DOC_ID,
    {
      ...normalizeClinicalAIProviderRoutingDocument(routing),
      updatedAt: new Date().toISOString(),
      updatedByEmail: updatedByEmail?.trim() || null,
    }
  );
};

const subscribeToClinicalAIProviderRouting = (
  onUpdate: (routing: ClinicalAIProviderRoutingDocument) => void,
  repository: ClinicalAIProviderRoutingRepository = firestoreDb
): (() => void) =>
  repository.subscribeDoc<Partial<ClinicalAIProviderRoutingDocument>>(
    getRoutingCollectionPath(),
    CLINICAL_AI_PROVIDER_ROUTING_DOC_ID,
    raw =>
      onUpdate(
        raw
          ? normalizeClinicalAIProviderRoutingDocument(raw)
          : createDefaultClinicalAIProviderRoutingDocument()
      )
  );

export const useClinicalAIProviderRouting = (updatedByEmail?: string | null) => {
  const [routing, setRouting] = useState<ClinicalAIProviderRoutingDocument>(() =>
    createDefaultClinicalAIProviderRoutingDocument()
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Mounted once: loading already starts true.
  useEffect(() => {
    const unsubscribe = subscribeToClinicalAIProviderRouting(nextRouting => {
      setRouting(nextRouting);
      setLoading(false);
      setError(null);
    });

    return unsubscribe;
  }, []);

  const save = useCallback(
    async (nextRouting: ClinicalAIProviderRoutingDocument) => {
      setSaving(true);
      setError(null);
      try {
        await saveClinicalAIProviderRouting({ routing: nextRouting, updatedByEmail });
        setRouting(nextRouting);
      } catch (saveError) {
        const message =
          saveError instanceof Error
            ? saveError.message
            : 'No se pudo guardar la configuración IA.';
        setError(message);
        throw saveError;
      } finally {
        setSaving(false);
      }
    },
    [updatedByEmail]
  );

  return {
    routing,
    setRouting,
    loading,
    saving,
    error,
    save,
  };
};
