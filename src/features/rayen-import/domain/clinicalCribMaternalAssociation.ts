import type { PatientData } from '@/types/domain/patient';

import { mapRayenBed } from '../mapping/bedMapping';
import { isValidRut, isSameRut } from '@/utils/rutUtils';
import type { RayenEncounter } from '../contracts/rayenSnapshot';
import type { MappedPatient } from '../mapping/rayenToPatientData';
import {
  extractMaternalNameFromRnLabel,
  formatRnOfMotherName,
  isNeonatalPlaceholderName,
  isUnusableNewbornRun,
} from './neonatalIdentityPolicy';

export { isUnusableNewbornRun } from './neonatalIdentityPolicy';

export interface MappedClinicalEncounter {
  encounter: RayenEncounter;
  mapped: MappedPatient;
  /** Raw incoming patientName from Eloísa before local name preservation, for maternal matching. */
  rawIncomingName?: string;
  /** Confirmed mother display name resolved during association. */
  associatedMotherName?: string;
  /** Confirmed mother clinical episode id resolved during association. */
  associatedMotherEpisodeId?: string;
  originatedAsClinicalCrib?: boolean;
  maternalAssociationConflict?: 'ambiguous' | 'unmatched' | 'location-mismatch';
  usesMaternalRun?: boolean;
  maternalAssociationBedId?: string;
}

const nameKey = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

/** Exact full name or first-given/first-family alias; no fuzzy matching and no bed tie-break. */
const maternalAlias = (candidate: MappedClinicalEncounter): string | undefined => {
  const first = candidate.mapped.patient.firstName?.trim().split(/\s+/)[0] ?? '';
  const family = candidate.mapped.patient.lastName ?? '';
  return nameKey(first) && nameKey(family) ? `${first} ${family}` : undefined;
};

/** The fields that tell a newborn apart; census and CUDYR report rows both carry them. */
interface NeonatalSignals {
  bedMode?: string;
  neonatalPlacementDecision?: unknown;
  neonatalMaternalRut?: string;
  patientName?: string;
  age?: string;
}

/** Known RN labels/decisions and neonatal age prove the role, never the physical bed alone. */
export const isNeonatalPatient = (patient: NeonatalSignals): boolean =>
  patient.bedMode === 'Cuna' ||
  Boolean(patient.neonatalPlacementDecision || patient.neonatalMaternalRut) ||
  Boolean(extractMaternalNameFromRnLabel(patient.patientName)) ||
  /^\d+d$/.test(patient.age ?? '');

/** A newborn's own document, leaving out a stored number that cannot be one. */
export const newbornOwnRut = (
  patient: NeonatalSignals & { rut?: string; documentType?: string }
): string =>
  isNeonatalPatient(patient) &&
  patient.documentType !== 'Pasaporte' &&
  isUnusableNewbornRun(patient.rut ?? '')
    ? ''
    : (patient.rut ?? '');

export const isMaternalCandidatePatient = (patient: PatientData): boolean =>
  !isNeonatalPatient(patient) && !patient.isBlocked && patient.biologicalSex !== 'Masculino';

/** Only an established pair of episodes can supersede the previously recorded maternal RUN. */
export const linkedMaternalRut = (parent: PatientData | undefined, episode: string) => {
  const crib = parent?.clinicalCrib;
  const link = crib?.neonatalPlacementDecision;
  return parent?.clinicalEpisodeId &&
    crib?.clinicalEpisodeId === episode &&
    link?.kind === 'mother' &&
    link.clinicalEpisodeId === episode &&
    link.parentEpisodeId === parent.clinicalEpisodeId &&
    isMaternalCandidatePatient(parent) &&
    parent.documentType !== 'Pasaporte' &&
    isValidRut(parent.rut)
    ? parent.rut
    : undefined;
};

export const associateClinicalCribsWithMothers = (
  candidates: MappedClinicalEncounter[],
  localNameFor: (candidate: MappedClinicalEncounter) => string | undefined,
  knownMotherFor: (candidate: MappedClinicalEncounter) =>
    | {
        episodeId: string;
        bedId: string;
        rut: string;
        motherName?: string;
        reviewed?: boolean;
        sourceRun?: string;
        sourcePlacementKey?: string;
        sourceRunIsMaternal?: boolean;
        parentConflict?: boolean;
      }
    | undefined,
  maternalCandidates: MappedClinicalEncounter[] = candidates
): MappedClinicalEncounter[] => {
  const mothers = maternalCandidates.filter(
    ({ mapped, originatedAsClinicalCrib }) =>
      !originatedAsClinicalCrib &&
      !mapped.isClinicalCrib &&
      mapped.bedId &&
      isMaternalCandidatePatient(mapped.patient)
  );
  const withMotherMetadata = (
    patient: PatientData,
    bedId: string,
    motherName?: string
  ): PatientData => {
    const cleanMother = motherName?.trim();
    const named =
      cleanMother && isNeonatalPlaceholderName(patient.patientName)
        ? { ...patient, ...formatRnOfMotherName(cleanMother) }
        : patient;
    return { ...named, bedId };
  };
  return candidates.map(candidate => {
    if (!candidate.mapped.isClinicalCrib) return candidate;
    // Some legacy RN episodes carry the progenitor RUN. A child's own RUN never
    // matches a principal patient and therefore falls through to the RN-de name.
    const run = candidate.encounter.run;
    const reviewedMother = knownMotherFor(candidate);
    if (reviewedMother?.parentConflict)
      return { ...candidate, maternalAssociationConflict: 'ambiguous' };
    const byRun = isValidRut(run)
      ? mothers.filter(mother => isSameRut(mother.encounter.run, run))
      : [];
    if (reviewedMother?.reviewed) {
      const foreignMother = byRun.some(
        mother => mother.encounter.encounterId !== reviewedMother.episodeId
      );
      if (foreignMother && !isSameRut(reviewedMother.sourceRun ?? '', run))
        return { ...candidate, maternalAssociationConflict: 'ambiguous' };
      const mother = mothers.find(m => m.encounter.encounterId === reviewedMother.episodeId);
      const bedId = mother?.mapped.bedId ?? reviewedMother.bedId;
      const motherName = mother?.mapped.patient.patientName ?? reviewedMother.motherName;
      const sourcePlacement = mapRayenBed(candidate.encounter);
      const sourceKey = `${sourcePlacement.bedId ?? ''}:cuna`;
      if (
        sourcePlacement.bedId &&
        sourcePlacement.bedId !== bedId &&
        sourceKey !== reviewedMother.sourcePlacementKey
      )
        return {
          ...candidate,
          maternalAssociationConflict: 'location-mismatch',
          maternalAssociationBedId: bedId,
        };
      return {
        ...candidate,
        associatedMotherName: motherName,
        associatedMotherEpisodeId: reviewedMother.episodeId,
        usesMaternalRun:
          isValidRut(run) &&
          (isSameRut(run, reviewedMother.rut) ||
            (reviewedMother.sourceRunIsMaternal === true &&
              isSameRut(run, reviewedMother.sourceRun ?? ''))),
        mapped: {
          ...candidate.mapped,
          bedId,
          patient: withMotherMetadata(candidate.mapped.patient, bedId, motherName),
        },
      };
    }
    const motherName =
      extractMaternalNameFromRnLabel(candidate.rawIncomingName) ??
      extractMaternalNameFromRnLabel(candidate.mapped.patient.patientName);
    const key = motherName ? nameKey(motherName) : '';
    const matches = byRun.length
      ? byRun
      : key
        ? mothers.filter(mother =>
            [mother.mapped.patient.patientName, localNameFor(mother), maternalAlias(mother)].some(
              name => name && nameKey(name) === key
            )
          )
        : [];
    if (matches.length > 1) return { ...candidate, maternalAssociationConflict: 'ambiguous' };
    if (!matches.length) {
      // Preserve a relationship already stored for this exact RN episode. A missing
      // active mother can be awaiting her administrative discharge in this same diff.
      const knownMother = knownMotherFor(candidate);
      if (!knownMother) return { ...candidate, maternalAssociationConflict: 'unmatched' };
      const activeMother = mothers.find(m => m.encounter.encounterId === knownMother.episodeId);
      const bedId = activeMother?.mapped.bedId ?? knownMother.bedId;
      const resolvedMotherName = activeMother?.mapped.patient.patientName ?? knownMother.motherName;
      const sourcePlacement = mapRayenBed(candidate.encounter);
      if (sourcePlacement.bedId && sourcePlacement.bedId !== bedId)
        return {
          ...candidate,
          maternalAssociationConflict: 'location-mismatch',
          maternalAssociationBedId: bedId,
        };
      return {
        ...candidate,
        associatedMotherName: resolvedMotherName,
        associatedMotherEpisodeId: knownMother.episodeId,
        usesMaternalRun: isValidRut(run) && isSameRut(run, knownMother.rut),
        mapped: {
          ...candidate.mapped,
          bedId,
          patient: withMotherMetadata(candidate.mapped.patient, bedId, resolvedMotherName),
        },
      };
    }
    const matchedMother = matches[0];
    if (!matchedMother?.mapped.bedId)
      return { ...candidate, maternalAssociationConflict: 'unmatched' };
    const bedId = matchedMother.mapped.bedId;
    const resolvedMotherName =
      localNameFor(matchedMother) || matchedMother.mapped.patient.patientName;
    const sourcePlacement = mapRayenBed(candidate.encounter);
    if (sourcePlacement.bedId && sourcePlacement.bedId !== bedId)
      return {
        ...candidate,
        maternalAssociationConflict: 'location-mismatch',
        maternalAssociationBedId: bedId,
      };
    return {
      ...candidate,
      associatedMotherName: resolvedMotherName,
      associatedMotherEpisodeId: matchedMother.encounter.encounterId,
      usesMaternalRun: byRun.length === 1,
      mapped: {
        ...candidate.mapped,
        bedId,
        patient: withMotherMetadata(candidate.mapped.patient, bedId, resolvedMotherName),
      },
    };
  });
};
