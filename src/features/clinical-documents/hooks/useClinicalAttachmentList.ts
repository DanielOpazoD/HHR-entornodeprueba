import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import type { ClinicalAttachmentRecord } from '../contracts/clinicalAttachmentContracts';

export interface AttachmentReadScope {
  hospitalId: string;
  episodeKey: string;
  patientRut: string;
  key: string;
}

export interface AttachmentReadFailure {
  message: string;
  retry: () => void;
}

type UpdateList = (items: ClinicalAttachmentRecord[]) => ClinicalAttachmentRecord[];
const EMPTY: ClinicalAttachmentRecord[] = [];

export const useClinicalAttachmentList = (
  scope: AttachmentReadScope | null,
  load: (scope: AttachmentReadScope) => Promise<ApplicationOutcome<ClinicalAttachmentRecord[]>>
) => {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    scope: AttachmentReadScope;
    items: ClinicalAttachmentRecord[];
    loading: boolean;
    error?: string;
  } | null>(null);
  const pending = useRef<{ key: string; updates: UpdateList[] } | null>(null);
  if ((result?.scope ?? null) !== scope) {
    setResult(scope ? { scope, items: EMPTY, loading: true } : null);
  }

  useEffect(() => {
    if (!scope) return;
    const read = { key: scope.key, updates: [] as UpdateList[] };
    pending.current = read;
    void load(scope)
      .then(outcome => {
        if (pending.current !== read) return;
        pending.current = null;
        if (outcome.status === 'failed') {
          setResult(
            previous =>
              previous && {
                ...previous,
                loading: false,
                error: outcome.userSafeMessage || 'No se pudieron cargar los archivos.',
              }
          );
          return;
        }
        const items = read.updates.reduce((items, update) => update(items), outcome.data);
        setResult({ scope, items, loading: false });
      })
      .catch(() => {
        if (pending.current !== read) return;
        pending.current = null;
        setResult(
          previous =>
            previous && {
              ...previous,
              loading: false,
              error: 'No se pudieron cargar los archivos.',
            }
        );
      });
    return () => {
      pending.current = null;
    };
  }, [scope, load, attempt]);

  const key = scope?.key;
  const update = useCallback(
    (change: UpdateList) => {
      if (!key) return;
      if (pending.current?.key === key) pending.current.updates.push(change);
      setResult(previous =>
        previous?.scope.key === key ? { ...previous, items: change(previous.items) } : previous
      );
    },
    [key]
  );

  const retry = () => {
    setResult(previous => previous && { ...previous, loading: true, error: undefined });
    setAttempt(n => n + 1);
  };

  return {
    items: result?.items ?? EMPTY,
    loading: result?.loading ?? false,
    failure: result?.error ? { message: result.error, retry } : null,
    update,
  };
};
