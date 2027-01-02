import { isOccupiedCensusPatient as isOccupied } from './censusReconciliationPredicates';
import type { PatientData } from '@/types/domain/patient';

import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { MappedClinicalEncounter } from './clinicalCribMaternalAssociation';
import {
  diffSyncablePatientFields,
  applyReviewedPatientChanges,
  mergeSyncablePatient,
} from './patientSyncPolicy';
import { hasCompatibleSourceDocumentType } from './censusPatientIdentityIndex';
import {
  clinicalCribDocumentIdentity,
  withClinicalCribDefaults,
} from './clinicalCribPlacementPolicy';
import {
  hasRegisteredNeonatalDocument,
  resolveNeonatalNameFields,
  resolvePreservedNeonatalOwnDocument,
} from './neonatalIdentityPolicy';

interface CurrentClinicalCribRef {
  parentBedId: string;
  patient: PatientData;
}

const preserveExistingCribIdentity = (
  current: PatientData,
  incoming: PatientData,
  options: {
    sourceRun: string;
    usesMaternalRun: boolean;
    unusableSourceRun: boolean;
    confirmedMotherName?: string;
  }
): PatientData => {
  const named = resolveNeonatalNameFields(current, incoming, options);
  const preservedDocument = resolvePreservedNeonatalOwnDocument(current, options.sourceRun, {
    provenMaternalRun: options.usesMaternalRun,
    unusableRun: options.unusableSourceRun,
  });
  return {
    ...named,
    rut: preservedDocument.rut,
    documentType: preservedDocument.documentType,
    identityStatus: preservedDocument.identityStatus,
  };
};

// Compare once. Only build a replacement when a synchronized field or the crib identity changed.
const existingCribChanges = (
  current: PatientData,
  incoming: PatientData
): CensusImportDiff['updates'][number]['changes'] => {
  const changes = diffSyncablePatientFields(current, incoming);
  if (
    !changes.length &&
    current.bedId === incoming.bedId &&
    (!incoming.identityStatus || incoming.identityStatus === current.identityStatus)
  )
    return [];
  const to = applyReviewedPatientChanges(current, incoming, changes);
  to.bedId = incoming.bedId;
  if (incoming.identityStatus) to.identityStatus = incoming.identityStatus;
  if (incoming.clinicalEpisodeId) to.clinicalEpisodeId = incoming.clinicalEpisodeId;
  return [{ field: 'clinicalCrib', from: current, to }];
};

const indexCurrentClinicalCribs = (current: DailyRecord) => {
  const byEpisode = new Map<string, CurrentClinicalCribRef>();
  const byDocument = new Map<string, CurrentClinicalCribRef>();
  for (const [parentBedId, parent] of Object.entries(current.beds)) {
    if (!isOccupied(parent?.clinicalCrib)) continue;
    const patient = parent.clinicalCrib;
    const ref = { parentBedId, patient };
    if (patient.clinicalEpisodeId) byEpisode.set(patient.clinicalEpisodeId, ref);
    const document = clinicalCribDocumentIdentity(patient.rut);
    if (document) byDocument.set(document, ref);
  }
  return { byEpisode, byDocument };
};

const isNumericEloisaEpisodeId = (value?: string): boolean => /^\d+$/.test((value ?? '').trim());

/**
 * Document fallback can hydrate a manual/legacy crib ID for the same hospitalization,
 * but must never link two distinct hospitalizations (e.g. a newborn readmission with a
 * different admission stamp or two distinct numeric Eloísa episodes) onto the prior crib.
 */
const canMatchCribByDocumentFallback = (
  stored: PatientData,
  incoming: PatientData,
  encounterId: string
): boolean => {
  const storedEpisode = (stored.clinicalEpisodeId ?? '').trim();
  const nextEpisode = encounterId.trim();
  if (storedEpisode && nextEpisode && storedEpisode === nextEpisode) return true;
  if (isNumericEloisaEpisodeId(storedEpisode) && isNumericEloisaEpisodeId(nextEpisode)) {
    return false;
  }
  if (
    stored.admissionDate &&
    incoming.admissionDate &&
    stored.admissionDate !== incoming.admissionDate
  ) {
    return false;
  }
  if (
    stored.admissionTime &&
    incoming.admissionTime &&
    stored.admissionTime !== incoming.admissionTime
  ) {
    return false;
  }
  return true;
};

// Resolve identity before location. A maternal document can never identify the newborn by itself.
const resolveCribIdentity = (
  { mapped, encounter, usesMaternalRun, associatedMotherName }: MappedClinicalEncounter,
  currentCribs: ReturnType<typeof indexCurrentClinicalCribs>
) => {
  const rawIncomingCrib = withClinicalCribDefaults(mapped.patient);
  const documentMatch = usesMaternalRun
    ? undefined
    : currentCribs.byDocument.get(clinicalCribDocumentIdentity(rawIncomingCrib.rut));
  const existingCrib =
    currentCribs.byEpisode.get(encounter.encounterId) ??
    (documentMatch &&
    canMatchCribByDocumentFallback(documentMatch.patient, rawIncomingCrib, encounter.encounterId) &&
    hasCompatibleSourceDocumentType(documentMatch.patient, encounter)
      ? documentMatch
      : undefined);
  const unusableSourceRun =
    !usesMaternalRun && !hasRegisteredNeonatalDocument(rawIncomingCrib) && Boolean(encounter.run);
  const nameOptions = {
    sourceRun: encounter.run,
    usesMaternalRun: Boolean(usesMaternalRun),
    unusableSourceRun,
    confirmedMotherName: associatedMotherName,
  };
  // While the RN has no personal RUN/passport, preserve curated local names while still upgrading
  // generic placeholders ("NN", "RN") or completing "RN de <Mother>" from valid Eloísa data.
  // When Eloísa carries a valid personal RUN/passport, still pass through the unified name policy
  // so a curated personal name is never downgraded back to "RN de <Mother>".
  const preserved = !existingCrib
    ? rawIncomingCrib
    : usesMaternalRun || !hasRegisteredNeonatalDocument(rawIncomingCrib)
      ? preserveExistingCribIdentity(existingCrib.patient, rawIncomingCrib, nameOptions)
      : resolveNeonatalNameFields(existingCrib.patient, rawIncomingCrib, nameOptions);
  // The source number is not the RN's own (the mother's RUN, or a newborn's unusable number):
  // a stored copy of it is dropped too, while a RUN entered in HHR stays.
  const sourceRunIsNotOwn = usesMaternalRun || (!rawIncomingCrib.rut && Boolean(encounter.run));
  const stored = existingCrib?.patient;
  const link = stored?.neonatalPlacementDecision;
  const storedId = clinicalCribDocumentIdentity(stored?.rut);
  // Drop an old copy only if it was explicitly identified as parental for this same RN.
  const copiedMaternalRun =
    usesMaternalRun &&
    link?.sourceRunIsMaternal &&
    link.clinicalEpisodeId === encounter.encounterId &&
    stored?.clinicalEpisodeId === encounter.encounterId &&
    !stored.documentManualOverride &&
    stored.documentType !== 'Pasaporte' &&
    storedId === clinicalCribDocumentIdentity(link.sourceRun);
  const incomingCrib =
    sourceRunIsNotOwn &&
    (!stored || storedId === clinicalCribDocumentIdentity(encounter.run) || copiedMaternalRun)
      ? {
          ...preserved,
          rut: '',
          documentType: 'RUT' as const,
          identityStatus: 'provisional' as const,
        }
      : preserved;
  return { existingCrib, incomingCrib };
};

/**
 * Reconciles occupied physical cribs as nested HHR clinical cribs.
 * It mutates only the supplied diff accumulator and never persists data.
 */
export const reconcileClinicalCribs = (
  current: DailyRecord,
  candidates: MappedClinicalEncounter[],
  diff: CensusImportDiff,
  confirmedPrincipalBedIds: ReadonlySet<string>,
  pendingDischargeIdentities: ReadonlySet<string> = new Set()
): void => {
  const currentCribs = indexCurrentClinicalCribs(current);
  const claimsByParent = new Map<string, number>();
  for (const { mapped } of candidates) {
    if (mapped.bedId) claimsByParent.set(mapped.bedId, (claimsByParent.get(mapped.bedId) ?? 0) + 1);
  }
  const reportedDuplicateParents = new Set<string>();

  for (const candidate of candidates) {
    const { encounter, mapped, maternalAssociationConflict, maternalAssociationBedId } = candidate;
    if (maternalAssociationConflict) {
      diff.conflicts.push({
        bedId: mapped.bedId ?? '',
        rut: mapped.patient.rut,
        patientName: mapped.patient.patientName,
        scope: 'clinical-crib',
        neonatalAssociationReview: true,
        reason:
          maternalAssociationConflict === 'location-mismatch'
            ? `Eloísa: cuna C-${mapped.bedId}. Madre: cama ${maternalAssociationBedId}. Confirma la ubicación del RN.`
            : maternalAssociationConflict === 'ambiguous'
              ? 'Identidad materna ambigua; no se modificó la asociación del RN.'
              : 'Sin coincidencia materna; se conserva la asociación del RN para revisión.',
        source: encounter,
      });
      continue;
    }
    const { existingCrib, incomingCrib } = resolveCribIdentity(candidate, currentCribs);
    const retainedParentMove =
      !encounter.clinicalCribParentBedId && existingCrib?.parentBedId === mapped.bedId
        ? diff.moves.find(entry => entry.fromBedId === mapped.bedId)
        : undefined;
    const parentBedId = retainedParentMove?.toBedId ?? mapped.bedId;
    if (!parentBedId) continue;
    const subject = {
      bedId: parentBedId,
      rut: incomingCrib.rut,
      patientName: incomingCrib.patientName,
    };
    const conflict = { ...subject, scope: 'clinical-crib' as const };
    if ((claimsByParent.get(parentBedId) ?? 0) > 1) {
      if (reportedDuplicateParents.has(parentBedId)) continue;
      reportedDuplicateParents.add(parentBedId);
      diff.conflicts.push({
        ...conflict,
        reason: `Dos recién nacidos de Rayen apuntan a la cuna RN de ${parentBedId}.`,
        source: encounter,
      });
      continue;
    }
    const parentMove = diff.moves.find(entry => entry.toBedId === parentBedId);
    const movingParent = parentMove ? current.beds[parentMove.fromBedId] : undefined;
    const parentAdmission = diff.admissions.find(entry => entry.bedId === parentBedId);
    const currentParent = current.beds[parentBedId];
    const incomingPrincipalConflict = diff.conflicts.findLast(
      entry =>
        entry.bedId === parentBedId &&
        clinicalCribDocumentIdentity(entry.rut) !==
          clinicalCribDocumentIdentity(incomingCrib.rut) &&
        entry.source
    );
    const principalRut =
      parentAdmission?.patient.rut ??
      movingParent?.rut ??
      incomingPrincipalConflict?.source?.run ??
      incomingPrincipalConflict?.rut ??
      currentParent?.rut;
    const recordActiveCrib = (): void => {
      (diff.activeClinicalCribs ??= []).push({
        parentBedId,
        principalRut,
        patient: incomingCrib,
        source: encounter,
      });
    };
    const cribMovesWithParent = !!parentMove && existingCrib?.parentBedId === parentMove.fromBedId;
    if (existingCrib && existingCrib.parentBedId !== parentBedId && !cribMovesWithParent) {
      diff.conflicts.push({
        ...conflict,
        neonatalAssociationReview: true,
        reason: `La cuna RN ya está asociada a ${existingCrib.parentBedId}; el cambio requiere revisión.`,
        source: encounter,
      });
      continue;
    }
    if (!confirmedPrincipalBedIds.has(parentBedId)) {
      recordActiveCrib();
      diff.conflicts.push({
        ...conflict,
        code: 'unconfirmed-principal-bed',
        reason: `La cama principal ${parentBedId} no fue confirmada en el censo activo de Rayen.`,
        source: encounter,
      });
      continue;
    }

    const effectivePrincipal = parentAdmission?.patient ?? movingParent ?? currentParent;
    if (effectivePrincipal?.biologicalSex === 'Masculino') {
      diff.conflicts.push({
        ...conflict,
        reason: `La cama principal ${parentBedId} no está ocupada por una madre compatible con la cuna RN.`,
        source: encounter,
      });
      continue;
    }

    const outgoingParentMove = diff.moves.find(entry => entry.fromBedId === parentBedId);
    const reparentsExistingCrib =
      !!existingCrib &&
      !!outgoingParentMove &&
      (!!parentMove || !!parentAdmission) &&
      !cribMovesWithParent;
    const outgoingCribUpdate: CensusImportDiff['updates'][number] | undefined =
      reparentsExistingCrib && isOccupied(currentParent)
        ? {
            bedId: outgoingParentMove.toBedId,
            rut: currentParent.rut,
            patientName: currentParent.patientName,
            changes: [{ field: 'clinicalCrib', from: existingCrib.patient, to: undefined }],
            patient: currentParent,
            source: outgoingParentMove.source,
          }
        : undefined;
    const updateParent = (
      parent: PatientData,
      changes: CensusImportDiff['updates'][number]['changes'],
      clearLegacyFlag = parent.hasCompanionCrib
    ) => {
      if (clearLegacyFlag) changes.push({ field: 'hasCompanionCrib', from: true, to: false });
      diff.updates.push({ ...subject, changes, patient: parent, source: encounter });
    };
    if (existingCrib && !reparentsExistingCrib) {
      const existingParent = current.beds[existingCrib.parentBedId];
      if (!isOccupied(existingParent)) {
        diff.conflicts.push({
          ...conflict,
          reason: `La cuna RN de ${parentBedId} no tiene una cama principal ocupada en HHR.`,
          source: encounter,
        });
        continue;
      }
      const changes = existingCribChanges(existingCrib.patient, incomingCrib);
      const clearLegacyFlag = existingParent.hasCompanionCrib === true;
      if (changes.length || clearLegacyFlag) {
        updateParent(existingParent, changes, clearLegacyFlag);
      } else {
        const identity = encounter.encounterId
          ? `episode:${encounter.encounterId}`
          : `document:${clinicalCribDocumentIdentity(incomingCrib.rut)}`;
        if (!pendingDischargeIdentities.has(identity)) diff.unchangedCount += 1;
      }
      recordActiveCrib();
      continue;
    }

    const reparentedCrib = existingCrib
      ? {
          ...mergeSyncablePatient(existingCrib.patient, incomingCrib),
          ...(incomingCrib.identityStatus ? { identityStatus: incomingCrib.identityStatus } : {}),
          bedId: parentBedId,
          clinicalEpisodeId:
            incomingCrib.clinicalEpisodeId || existingCrib.patient.clinicalEpisodeId,
        }
      : incomingCrib;
    if (parentAdmission) {
      parentAdmission.patient = {
        ...parentAdmission.patient,
        hasCompanionCrib: false,
        clinicalCrib: reparentedCrib,
      };
      if (outgoingCribUpdate) diff.updates.push(outgoingCribUpdate);
      recordActiveCrib();
      continue;
    }
    const effectiveParent = parentMove ? movingParent : currentParent;
    if (!isOccupied(effectiveParent)) {
      diff.conflicts.push({
        ...conflict,
        reason: `La cuna RN ${parentBedId} no tiene una cama principal ocupada en HHR.`,
        source: encounter,
      });
      continue;
    }
    if (isOccupied(effectiveParent.clinicalCrib)) {
      diff.conflicts.push({
        ...conflict,
        neonatalAssociationReview: true,
        reason: `La cuna RN de ${parentBedId} ya está ocupada por ${effectiveParent.clinicalCrib.patientName}.`,
        source: encounter,
      });
      continue;
    }
    if (outgoingCribUpdate) diff.updates.push(outgoingCribUpdate);
    updateParent(effectiveParent, [
      { field: 'clinicalCrib', from: effectiveParent.clinicalCrib, to: reparentedCrib },
    ]);
    recordActiveCrib();
  }
};
