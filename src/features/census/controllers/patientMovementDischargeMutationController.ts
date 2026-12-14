import type { PatientData } from '@/types/domain/patient';

import { DischargeData, DischargeType } from '@/types/domain/movements';

import type { DischargeAddCommandPayload } from '@/types/movements';
import {
  buildClearedBedPatient,
  type MovementAuditEntry,
  type MovementSource,
} from '@/features/census/controllers/patientMovementCreationSharedController';
import { ensurePatientClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { buildMovementRow } from '@/application/census/movementRowBuilder';

export const buildDischargeEntries = (
  { patient, bedId, bedDef, stamp, createId, provenance }: MovementSource,
  payload: DischargeAddCommandPayload
): {
  discharges: DischargeData[];
  auditEntries: MovementAuditEntry[];
} => {
  const {
    status,
    cribStatus,
    type: dischargeType,
    typeOther: dischargeTypeOther,
    dischargeTarget: target = 'both',
  } = payload;
  const discharges: DischargeData[] = [];
  const auditEntries: MovementAuditEntry[] = [];
  const crib = patient.clinicalCrib;
  const recordDischarge = (
    person: PatientData,
    isNested: boolean,
    personStatus: DischargeData['status']
  ) => {
    const movementId = createId();
    const subtype = {
      dischargeType: personStatus === 'Vivo' ? (dischargeType as DischargeType) : undefined,
      dischargeTypeOther: dischargeType === 'Otra' ? dischargeTypeOther : undefined,
    };
    discharges.push({
      ...buildMovementRow({
        id: movementId,
        patient: person,
        bedId,
        bedDef,
        stamp,
        isNested,
        provenance,
      }),
      status: personStatus,
      ...(isNested ? {} : subtype),
    });
    auditEntries.push({
      movementId,
      bedId,
      patientName: person.patientName,
      rut: person.rut,
      status: personStatus,
      diagnosis: person.pathology,
      ...stamp,
      ...subtype,
      clinicalEpisodeId: person.clinicalEpisodeId,
    });
  };

  // A manual discharge undoes the mother together with her crib, so her copy keeps it.
  if (target === 'mother' || target === 'both') {
    recordDischarge(ensurePatientClinicalEpisodeId(patient), false, status);
  }

  if ((target === 'baby' || target === 'both') && crib?.patientName && cribStatus) {
    recordDischarge(ensurePatientClinicalEpisodeId(crib), true, cribStatus);
  }

  return {
    discharges,
    auditEntries,
  };
};

export const resolveDischargeUpdatedBed = (
  source: MovementSource,
  target: DischargeAddCommandPayload['dischargeTarget'] = 'both'
): PatientData => {
  const { patient, bedId, createEmptyPatient } = source;
  if (target !== 'mother' && target !== 'both') return { ...patient, clinicalCrib: undefined };
  if (target === 'mother' && patient.clinicalCrib?.patientName) {
    return {
      ...createEmptyPatient(bedId),
      ...patient.clinicalCrib,
      location: patient.location,
      bedMode: 'Cuna',
      clinicalCrib: undefined,
      hasCompanionCrib: false,
    };
  }
  return buildClearedBedPatient(source);
};
