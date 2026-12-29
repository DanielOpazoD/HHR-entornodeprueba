import type { PatientData } from '@/types/domain/patient';

import type { createMaternalLookup } from './neonatalMaternalLookupIdentity';
import type { CensusPatientIdentityIndex } from './censusPatientIdentityIndex';
import {
  isDischargedEncounter,
  isOccupiedCensusPatient as isOccupied,
} from './censusReconciliationPredicates';
import { Specialty } from '@/types/domain/patientClassification';
import { normalizeRut } from '@/utils/rutUtils';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenEncounter } from '../contracts/rayenSnapshot';
import {
  associateClinicalCribsWithMothers,
  isNeonatalPatient,
  isMaternalCandidatePatient,
  linkedMaternalRut,
  isUnusableNewbornRun,
  type MappedClinicalEncounter,
} from './clinicalCribMaternalAssociation';
import {
  hasRegisteredNeonatalDocument,
  isNeonatalPlaceholderName,
  resolveNeonatalNameFields,
  resolvePreservedNeonatalOwnDocument,
} from './neonatalIdentityPolicy';

export type { MappedClinicalEncounter } from './clinicalCribMaternalAssociation';

export const hasRegisteredClinicalCribRut = (patient: PatientData): boolean =>
  hasRegisteredNeonatalDocument(patient);

export const withClinicalCribDefaults = (patient: PatientData): PatientData => ({
  ...patient,
  specialty: Specialty.PEDIATRIA,
  identityStatus: hasRegisteredNeonatalDocument(patient, { allowLegacyPassportShape: true })
    ? 'official'
    : 'provisional',
});

export const prepareActiveClinicalPlacements = (
  current: DailyRecord,
  encounters: RayenEncounter[],
  reported: ReadonlyMap<RayenEncounter, MappedClinicalEncounter['mapped']>,
  lookupMother: ReturnType<typeof createMaternalLookup>,
  { findCurrent, findCurrentCrib }: CensusPatientIdentityIndex
): MappedClinicalEncounter[] => {
  const candidates = encounters.map(encounter => {
    // Keep raw placement and original Eloísa name separate from local name preservation.
    const mapped = { ...reported.get(encounter)! };
    const rawIncomingName = mapped.patient.patientName;
    const principal = findCurrent(encounter);
    const crib = findCurrentCrib(encounter);
    const matches = [principal, crib];
    const reviewed =
      matches.find(p => p?.patient.clinicalEpisodeId === encounter.encounterId) ??
      matches.find(Boolean);
    const decision = reviewed?.patient.neonatalPlacementDecision;
    const reviewedNeonate = reviewed && isNeonatalPatient(reviewed.patient);
    const neonatal = reviewedNeonate || isNeonatalPatient(mapped.patient);
    const mother = neonatal ? lookupMother(encounter.encounterId, encounter.run) : undefined;
    const maternalRut =
      mother?.rut || decision?.maternalRut || reviewed?.patient.neonatalMaternalRut;
    const sourceRun = normalizeRut(encounter.run);
    const provenMaternalRun = Boolean(
      (maternalRut && normalizeRut(maternalRut) === sourceRun) ||
      (decision?.sourceRunIsMaternal === true &&
        normalizeRut(decision.sourceRun ?? '') === sourceRun)
    );
    const parentalRun = Boolean(provenMaternalRun || mother);
    const unusableRun =
      neonatal &&
      Boolean(encounter.run) &&
      !parentalRun &&
      reviewed?.patient.documentType !== 'Pasaporte' &&
      isUnusableNewbornRun(encounter.run);
    if (neonatal && (!encounter.run || parentalRun || unusableRun)) {
      const sameEpisode = reviewed?.patient.clinicalEpisodeId === encounter.encounterId;
      const preservedDocument = sameEpisode
        ? resolvePreservedNeonatalOwnDocument(reviewed.patient, encounter.run, {
            provenMaternalRun,
            unusableRun,
          })
        : {
            rut: '',
            documentType: mapped.patient.documentType,
            identityStatus: 'provisional' as const,
          };
      const namedPatient = sameEpisode
        ? resolveNeonatalNameFields(reviewed.patient, mapped.patient, {
            usesMaternalRun: parentalRun,
            unusableSourceRun: unusableRun,
            confirmedMotherName: decision?.maternalName,
          })
        : mapped.patient;
      mapped.patient = {
        ...namedPatient,
        ...(maternalRut ? { neonatalMaternalRut: maternalRut } : {}),
        rut: preservedDocument.rut,
        documentType: preservedDocument.documentType,
        identityStatus: preservedDocument.identityStatus,
      };
    }
    if (
      (reviewedNeonate || isNeonatalPatient(mapped.patient)) &&
      hasRegisteredNeonatalDocument(mapped.patient, { allowLegacyPassportShape: true })
    )
      mapped.patient = { ...mapped.patient, identityStatus: 'official' };
    if (
      mapped.isClinicalCrib &&
      reviewed?.patient.bedMode === 'Cama' &&
      reviewed.patient.clinicalEpisodeId === encounter.encounterId &&
      (!decision ||
        (decision.kind === 'independent' &&
          decision.clinicalEpisodeId === encounter.encounterId &&
          decision.bedId === reviewed.bedId))
    ) {
      return {
        encounter,
        rawIncomingName,
        originatedAsClinicalCrib: true,
        mapped: {
          ...mapped,
          bedId: reviewed.bedId,
          isClinicalCrib: false,
          patient: {
            ...mapped.patient,
            bedId: reviewed.bedId,
            bedMode: 'Cama' as const,
          },
        },
      };
    }
    const retained =
      !mapped.bedId && (crib ?? (principal?.patient.bedMode === 'Cuna' && principal));
    return {
      encounter,
      rawIncomingName,
      originatedAsClinicalCrib: mapped.isClinicalCrib || Boolean(decision),
      mapped: retained
        ? {
            ...mapped,
            bedId: retained.bedId,
            isClinicalCrib: true,
            patient: { ...mapped.patient, bedId: retained.bedId, bedMode: 'Cuna' as const },
          }
        : mapped,
    };
  });
  if (!candidates.some(item => item.mapped.isClinicalCrib)) return candidates;
  // Closed mothers retained in HHR can still identify an active newborn.
  const selected = new Set(encounters.map(e => e.encounterId));
  const reportedBeds = new Set<string>();
  const retainedMothers = [...reported].flatMap(([encounter, mapped]) => {
    if (!mapped.isClinicalCrib && mapped.bedId) reportedBeds.add(mapped.bedId);
    if (mapped.isClinicalCrib || selected.has(encounter.encounterId)) return [];
    const closed = isDischargedEncounter(encounter);
    const known = findCurrent(encounter);
    if (
      (closed && known?.patient.clinicalEpisodeId !== encounter.encounterId) ||
      known?.patient.neonatalPlacementDecision
    )
      return [];
    const bedId = closed && !encounter.verifiedBedPlacement && known ? known.bedId : mapped.bedId;
    return bedId ? [{ encounter, mapped: { ...mapped, bedId } }] : [];
  });
  return promoteUnattachedClinicalCribs(
    current,
    associateClinicalCribsWithMothers(
      candidates,
      candidate => findCurrent(candidate.encounter)?.patient.patientName,
      candidate => {
        const known = findCurrentCrib(candidate.encounter);
        if (!known || known.patient.clinicalEpisodeId !== candidate.encounter.encounterId) return;
        const parent = current.beds[known.bedId];
        const decision = known.patient.neonatalPlacementDecision;
        const sameEpisode = decision?.clinicalEpisodeId === candidate.encounter.encounterId;
        const reviewedMother = sameEpisode && decision?.kind === 'mother';
        const maternalRut =
          linkedMaternalRut(parent, candidate.encounter.encounterId) ||
          (sameEpisode && decision?.maternalRut) ||
          known.patient.neonatalMaternalRut;
        if (
          parent &&
          (!isMaternalCandidatePatient(parent) ||
            (maternalRut && normalizeRut(maternalRut) !== normalizeRut(parent.rut ?? '')))
        )
          return {
            episodeId: parent.clinicalEpisodeId ?? '',
            bedId: known.bedId,
            rut: parent.rut,
            parentConflict: true,
          };

        if (
          reviewedMother &&
          decision.parentEpisodeId &&
          decision.parentEpisodeId !== parent?.clinicalEpisodeId
        )
          return {
            episodeId: decision.parentEpisodeId,
            bedId: known.bedId,
            rut: decision.maternalRut ?? '',
            reviewed: true,
            sourceRun: decision.sourceRun,
            parentConflict: true,
          };
        return parent?.clinicalEpisodeId
          ? {
              episodeId: parent.clinicalEpisodeId,
              bedId: known.bedId,
              rut: parent.rut,
              motherName: parent.patientName,
              sourceRun: decision?.sourceRun,
              sourcePlacementKey: decision?.sourcePlacementKey,
              sourceRunIsMaternal: decision?.sourceRunIsMaternal,
              reviewed: reviewedMother && decision.parentEpisodeId === parent.clinicalEpisodeId,
            }
          : undefined;
      },
      [...candidates, ...retainedMothers].filter(
        c =>
          (!isDischargedEncounter(c.encounter) ||
            findCurrent(c.encounter)?.patient.clinicalEpisodeId === c.encounter.encounterId) &&
          !current.beds[c.mapped.bedId ?? '']?.isBlocked
      )
    ),
    reportedBeds
  );
};

export const shouldReconcileAsPrincipal = (
  candidate: MappedClinicalEncounter,
  findCurrent: CensusPatientIdentityIndex['findCurrent'],
  wasClinicalCribDischargedInHhr: (encounter: RayenEncounter) => boolean
): boolean => {
  const { encounter, mapped } = candidate;
  const isPromoted =
    !!mapped.isClinicalCrib && !!mapped.bedId && findCurrent(encounter)?.patient.bedMode === 'Cuna';
  return (
    (!mapped.isClinicalCrib || isPromoted) &&
    !(
      (candidate.originatedAsClinicalCrib ?? mapped.isClinicalCrib) &&
      wasClinicalCribDischargedInHhr(encounter)
    )
  );
};

/**
 * The text a crib's document is matched by when no episode matches. Letters stay, so two passports
 * that share digits are two documents and a passport never equals a RUN (ID-01); only separators
 * and letter case are ignored, as Eloísa and manual entry differ in both. A declared source
 * document type is checked separately because older captures omit it.
 */
export const clinicalCribDocumentIdentity = (document?: string): string =>
  (document ?? '').replace(/[^0-9a-z]/gi, '').toUpperCase();

export const pendingClinicalCribDischargeIdentities = (
  candidates: MappedClinicalEncounter[]
): ReadonlySet<string> =>
  new Set(
    candidates.map(({ encounter, mapped }) =>
      encounter.encounterId
        ? `episode:${encounter.encounterId}`
        : `document:${clinicalCribDocumentIdentity(mapped.patient.rut)}`
    )
  );

/**
 * A Rayen "Cuna" is virtual only while its equivalent physical bed has a principal patient.
 * When no principal encounter is reported and the HHR bed is free, the newborn occupies that
 * physical bed as a principal patient and therefore counts towards the service's 18 beds.
 */
export const promoteUnattachedClinicalCribs = (
  current: DailyRecord,
  candidates: MappedClinicalEncounter[],
  reportedPrincipalBedIds: ReadonlySet<string>
): MappedClinicalEncounter[] =>
  candidates.map(candidate => {
    const { mapped } = candidate;
    const bedId = mapped.bedId;
    const unnamedUnmatched =
      candidate.maternalAssociationConflict === 'unmatched' &&
      isNeonatalPlaceholderName(mapped.patient.patientName);
    if (
      !mapped.isClinicalCrib ||
      candidate.maternalAssociationConflict === 'ambiguous' ||
      candidate.maternalAssociationConflict === 'location-mismatch' ||
      unnamedUnmatched ||
      !bedId ||
      reportedPrincipalBedIds.has(bedId) ||
      isOccupied(current.beds[bedId])
    ) {
      return candidate;
    }

    return {
      ...candidate,
      maternalAssociationConflict: undefined,
      mapped: {
        ...mapped,
        isClinicalCrib: false,
        patient: withClinicalCribDefaults({
          ...mapped.patient,
          bedId,
          // The newborn is the principal occupant of the physical slot, configured as a crib.
          bedMode: 'Cuna',
        }),
      },
    };
  });
