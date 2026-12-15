import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getActiveHospitalId } from '@/constants/activeHospital';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import type { ClinicalInitialBlockDraft } from '@/features/census/controllers/clinicalInitialBlockEditorController';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';
import { openClinicalDraft } from '@/services/storage/indexeddb/clinicalDraftStorage';
import type { PatientData } from '@/types/domain/patient';

type Delta = Partial<
  Pick<ClinicalInitialBlockDraft, 'pathology' | 'specialtySelection' | 'treatingPhysicianKey'>
>;
type Slot = Awaited<ReturnType<typeof openClinicalDraft<Delta>>>;

function changedFields(initial: ClinicalInitialBlockDraft, draft: ClinicalInitialBlockDraft) {
  const changes: Delta = {};
  for (const field of ['pathology', 'specialtySelection', 'treatingPhysicianKey'] as const) {
    if (draft[field] !== initial[field]) changes[field] = draft[field];
  }
  return Object.keys(changes).length ? changes : null;
}

export function useClinicalDraftRecovery(
  author: AuthoringSessionGuard,
  data: PatientData,
  scopeKey: string | undefined,
  initial: ClinicalInitialBlockDraft,
  draft: ClinicalInitialBlockDraft
) {
  const scope =
    scopeKey && resolveAccreditedClinicalEpisodeId(data) && author.session.generation
      ? JSON.stringify([getActiveHospitalId(), scopeKey, data.bedMode === 'Cuna'])
      : undefined;
  const base = JSON.stringify([
    data.pathology,
    data.specialty,
    data.specialtyAssignment?.decisionId,
    data.treatingPhysicianId,
    data.treatingPhysicianName,
    data.dismissedTreatingPhysician,
    data.diagnosisManualOverride,
    data.diagnosisManualOverrideBase,
  ]);
  const [original] = useState(base);
  const [slot, setSlot] = useState<Slot>();
  const [offer, setOffer] = useState<Slot['pending']>();
  const [failed, setFailed] = useState(false);
  const [restored, setRestored] = useState(false);
  const earlyEdit = useRef<Delta | null>(null);
  const scheduled = useRef<(() => void) | null>(null);
  const hasBackup = useRef(false);
  const delta = useMemo(() => changedFields(initial, draft), [initial, draft]);

  useEffect(() => {
    if (!scope || !author.isCurrent()) return;
    let active = true;
    const opening = openClinicalDraft<Delta>(author, scope, original);
    void opening
      .then(result => {
        if (!active || !author.isCurrent()) return;
        setSlot(result);
        setOffer(result.pending);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      // Leave a recoverable draft even when the editor closes before IndexedDB opens.
      const edit = earlyEdit.current;
      if (edit)
        void opening
          .then(async result => {
            if (!result.pending && author.isCurrent()) await result.write(edit);
          })
          .catch(() => undefined);
    };
  }, [scope, author, original]);

  const remove = useCallback(() => {
    scheduled.current = null;
    earlyEdit.current = null;
    if (!offer && !hasBackup.current) return;
    hasBackup.current = false;
    setOffer(undefined);
    if (slot) void slot.write(null).catch(() => setFailed(true));
  }, [slot, offer]);

  useEffect(() => {
    if (!offer) return;
    const timer = window.setTimeout(remove, Math.max(0, offer.expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [offer, remove]);

  useEffect(() => {
    earlyEdit.current = !slot && scope ? delta : null;
    if (!slot || offer || !scope) return;
    scheduled.current = null;
    if (!delta && !hasBackup.current) return;
    const flush = () => {
      if (scheduled.current !== flush) return;
      scheduled.current = null;
      hasBackup.current = Boolean(delta);
      void slot.write(delta).then(
        () => setFailed(false),
        () => setFailed(true)
      );
    };
    scheduled.current = flush;
    const timer = window.setTimeout(flush, 300);
    return () => window.clearTimeout(timer);
  }, [delta, slot, offer, scope]);

  useEffect(() => {
    const flush = () => scheduled.current?.();
    const hidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
      flush();
    };
  }, []);

  const restore = () => {
    if (
      !offer ||
      offer.conflict ||
      base !== original ||
      delta ||
      !author.isCurrent() ||
      Date.now() >= offer.expires
    )
      return;
    hasBackup.current = true;
    setRestored(true);
    setOffer(undefined);
    return {
      ...initial,
      ...offer.delta,
      specialtyTouched: offer.delta.specialtySelection !== undefined,
      physicianTouched: offer.delta.treatingPhysicianKey !== undefined,
    };
  };
  return {
    dirty: !!delta,
    offer,
    remove,
    restore,
    failed,
    conflict: !!offer?.conflict || ((!!offer || restored) && original !== base),
  };
}
