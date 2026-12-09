import type { PatientData } from '@/types/domain/patient';

import { isValidRut } from '@/utils/rutUtils';
import { normalizePatientRut } from './censusPatientIdentityIndex';
import type { EgresoLookupTarget } from '../contracts/egresoLookup';
import type { EgresoReportRow } from '../contracts/egresoReport';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { correctedStamp } from './egresoReportPolicy';
import { previousCensusDate } from './previousCensusContinuity';
import { neonatalMaternalLookupRut } from './neonatalMaternalLookupIdentity';

export interface PreviousCensusEgresoCandidate extends EgresoLookupTarget {
  patientName: string;
  fromClinicalCrib: boolean;
  /** Distinct from the lookup RUN, which may belong to the parent. */
  personalRun?: string;
}

export const normalizedName = (value: string | undefined): string =>
  (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();

export const previousCensusEgresoIdentity = (
  run: string | undefined,
  patientName: string | undefined,
  dischargeDay: string
): string => {
  const normalizedRun = normalizePatientRut(run);
  const name = normalizedName(patientName);
  return normalizedRun && name && /^\d{4}-\d{2}-\d{2}$/.test(dischargeDay)
    ? `${normalizedRun}|${dischargeDay}|${name}`
    : '';
};

export const previousCensusEgresoRowIdentity = (row: EgresoReportRow): string => {
  const day =
    correctedStamp(row.fechaEgreso, row.correctedDay, row.correctedTime).correctedDay ?? '';
  return previousCensusEgresoIdentity(row.run, row.patientName, day);
};

type PreviousOccupantPatient = Pick<
  PatientData,
  'clinicalEpisodeId' | 'patientName' | 'rut' | 'documentType' | 'neonatalMaternalRut'
> & { bedMode?: PatientData['bedMode'] };

interface PreviousOccupant {
  patient: PreviousOccupantPatient;
  fromClinicalCrib: boolean;
  lookupRun: string;
  isActive: boolean;
}

const occupantIdentityWithoutDay = (
  patient: Pick<PreviousOccupantPatient, 'rut' | 'patientName'>
): string => `${normalizePatientRut(patient.rut)}|${normalizedName(patient.patientName)}`;

/**
 * Builds exact lookup targets for identified D-1/selected-census occupants so the exact API lookup
 * can disambiguate rows sharing RUN/day (mother + newborn, or same-day exit + readmission).
 * The lookup still has to confirm the exact episode's administrative discharge; absence alone
 * never creates a movement. Duplicate active occupants or legacy rows without exact episode IDs
 * still fail closed.
 */
export const previousCensusEgresoCandidates = (
  previous: DailyRecord | null | undefined,
  rows: readonly EgresoReportRow[],
  reportDate: string,
  historicalPresence = false
): PreviousCensusEgresoCandidate[] => {
  if (!previous || ![reportDate, previousCensusDate(reportDate)].includes(previous.date)) return [];
  const eligibleRows = rows.filter(row => {
    const day = correctedStamp(row.fechaEgreso, row.correctedDay, row.correctedTime).correctedDay;
    // A later discharge can prove yesterday's presence. This is exact-episode discovery only;
    // the movement planner still owns the discharge's actual clinical day.
    return previous.date === reportDate
      ? day === reportDate ||
          Boolean(historicalPresence && day && previousCensusDate(day) === reportDate)
      : day === previous.date || day === reportDate;
  });
  const rowIdentityCount = new Map<string, number>();
  for (const row of eligibleRows) {
    const identity = previousCensusEgresoRowIdentity(row);
    if (identity) rowIdentityCount.set(identity, (rowIdentityCount.get(identity) ?? 0) + 1);
  }

  const activeOccupants: PreviousOccupant[] = Object.values(previous.beds).flatMap(patient => [
    ...(patient?.patientName?.trim()
      ? [{ patient, fromClinicalCrib: false, lookupRun: patient.rut ?? '', isActive: true }]
      : []),
    ...(patient?.clinicalCrib?.patientName?.trim()
      ? [
          {
            patient: patient.clinicalCrib,
            fromClinicalCrib: true,
            lookupRun:
              patient.clinicalCrib.rut ||
              (isValidRut(patient.clinicalCrib.neonatalMaternalRut ?? '')
                ? patient.clinicalCrib.neonatalMaternalRut
                : '') ||
              neonatalMaternalLookupRut(
                previous,
                [],
                patient.clinicalCrib.clinicalEpisodeId ?? '',
                patient.rut
              ) ||
              '',
            isActive: true,
          },
        ]
      : []),
  ]);
  const recordedOccupants: PreviousOccupant[] = [
    ...(previous.discharges ?? []),
    ...(previous.transfers ?? []),
    ...(previous.cma ?? []),
  ]
    .filter(
      movement =>
        !movement.deletedAt && Boolean(movement.originalData || movement.clinicalEpisodeId)
    )
    .map(movement => {
      const patient: PreviousOccupantPatient = {
        clinicalEpisodeId: movement.clinicalEpisodeId || movement.originalData?.clinicalEpisodeId,
        patientName: movement.patientName,
        rut: movement.rut ?? movement.originalData?.rut ?? '',
        bedMode: movement.originalData?.bedMode,
        documentType: movement.originalData?.documentType,
        neonatalMaternalRut: movement.originalData?.neonatalMaternalRut,
      };
      return {
        patient,
        fromClinicalCrib:
          ('isNested' in movement && movement.isNested === true) || patient.bedMode === 'Cuna',
        lookupRun:
          patient.rut ||
          (isValidRut(patient.neonatalMaternalRut ?? '') ? patient.neonatalMaternalRut! : ''),
        isActive: false,
      };
    });
  const occupants = [
    ...new Map(
      [...activeOccupants, ...recordedOccupants].map(item => [
        [
          item.patient.clinicalEpisodeId,
          item.lookupRun,
          item.patient.patientName,
          item.fromClinicalCrib,
        ].join('|'),
        item,
      ])
    ).values(),
  ];
  const occupantsByIdentity = new Map<string, PreviousOccupant[]>();
  for (const occupant of occupants) {
    const identity = occupantIdentityWithoutDay({ ...occupant.patient, rut: occupant.lookupRun });
    const existing = occupantsByIdentity.get(identity) ?? [];
    occupantsByIdentity.set(identity, [...existing, occupant]);
  }
  // One identity may legitimately hold one active episode plus earlier recorded outcomes (alta,
  // traslado or CMA) on a same-day readmission, provided at most one bed is active and every
  // episode carries a distinct numeric encounter ID so exact lookup can separate them safely.
  const canDisambiguateIdentity = (identity: string): boolean => {
    const group = occupantsByIdentity.get(identity) ?? [];
    if (group.length === 0) return false;
    if (group.length === 1) return true;
    const activeCount = group.filter(item => item.isActive).length;
    if (activeCount > 1) return false;
    const episodeIds = group.map(item => item.patient.clinicalEpisodeId?.trim() ?? '');
    return (
      episodeIds.every(episodeId => /^\d+$/.test(episodeId)) &&
      new Set(episodeIds).size === group.length
    );
  };

  return occupants.flatMap(({ patient, fromClinicalCrib, lookupRun }) => {
    const encounterId = patient.clinicalEpisodeId?.trim() ?? '';
    const patientIdentity = occupantIdentityWithoutDay({ ...patient, rut: lookupRun });
    if (
      !normalizePatientRut(lookupRun) ||
      !/^\d+$/.test(encounterId) ||
      !canDisambiguateIdentity(patientIdentity)
    )
      return [];
    const matchingRows = eligibleRows.filter(
      row =>
        `${normalizePatientRut(row.run)}|${normalizedName(row.patientName)}` === patientIdentity
    );
    const row = matchingRows.length === 1 ? matchingRows[0] : undefined;
    if (!row) return [];
    const rowIdentity = previousCensusEgresoRowIdentity(row);
    if (!rowIdentity || rowIdentityCount.get(rowIdentity) !== 1) return [];
    const dischargeDay = correctedStamp(
      row.fechaEgreso,
      row.correctedDay,
      row.correctedTime
    ).correctedDay;
    if (!dischargeDay) return [];
    return [
      {
        run: lookupRun,
        ...(!patient.rut ? { personalRun: '' } : {}),
        ...(patient.documentType === 'Pasaporte' ? { documentType: 'Pasaporte' as const } : {}),
        encounterId,
        dischargeDay,
        patientName: patient.patientName ?? '',
        fromClinicalCrib,
      },
    ];
  });
};
