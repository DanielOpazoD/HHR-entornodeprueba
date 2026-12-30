import type { DailyRecord } from '@/types/domain/dailyRecord';
import type {
  CMAData,
  DischargeData,
  MovementClassification,
  TransferData,
} from '@/types/domain/movements';
import {
  buildReclassifiedMovementProvenance,
  stableReclassifiedMovementId,
} from '@/application/census/movementProvenancePolicy';

export type MovementCreateId = () => string;
export type CmaWithOriginalBed = CMAData & { originalBedId: string };

export interface MovementReclassificationContext {
  actor?: string;
  at?: string;
}

const DEFAULT_CMA_INTERVENTION_TYPE: CMAData['interventionType'] = 'Cirugía Mayor Ambulatoria';
export const DEFAULT_HOME_DISCHARGE_TYPE: DischargeData['dischargeType'] = 'Domicilio (Habitual)';

export const hasOriginalBed = (item: CMAData | undefined): item is CmaWithOriginalBed =>
  Boolean(item?.originalBedId?.trim());

const reclassifiedProvenance = (
  item: DischargeData | TransferData | CMAData,
  previousClassification: MovementClassification,
  context?: MovementReclassificationContext
) =>
  buildReclassifiedMovementProvenance({
    previousMovementId: item.id,
    previousClassification,
    previousProvenance: item.movementProvenance,
    actor: context?.actor,
    at: context?.at ?? new Date().toISOString(),
  });

const buildCma = (
  item: DischargeData | TransferData,
  previous: 'discharge' | 'transfer',
  createId: MovementCreateId,
  context?: MovementReclassificationContext
): CMAData => ({
  id: stableReclassifiedMovementId(item.id, 'cma', createId),
  movementDate: item.movementDate,
  bedName: item.bedName,
  patientName: item.patientName,
  rut: item.rut,
  age: item.age || '',
  birthDate: item.originalData?.birthDate,
  biologicalSex: item.originalData?.biologicalSex,
  insurance: (item.insurance || item.originalData?.insurance) as CMAData['insurance'],
  admissionOrigin: item.originalData?.admissionOrigin,
  admissionOriginDetails: item.originalData?.admissionOriginDetails,
  origin: (item.origin || item.originalData?.origin) as CMAData['origin'],
  isRapanui: item.isRapanui ?? item.originalData?.isRapanui,
  diagnosis: item.diagnosis,
  cie10Code: item.originalData?.cie10Code,
  cie10Description: item.originalData?.cie10Description,
  specialty: item.specialty || '',
  interventionType: DEFAULT_CMA_INTERVENTION_TYPE,
  dischargeTime: item.time,
  timestamp: new Date().toISOString(),
  originalBedId: item.bedId,
  originalData: item.originalData,
  clinicalEpisodeId: item.clinicalEpisodeId,
  movementProvenance: reclassifiedProvenance(item, previous, context),
});

export const buildCmaFromDischarge = (
  item: DischargeData,
  createId: MovementCreateId,
  context?: MovementReclassificationContext
) => buildCma(item, 'discharge', createId, context);

export const buildCmaFromTransfer = (
  item: TransferData,
  createId: MovementCreateId,
  context?: MovementReclassificationContext
) => buildCma(item, 'transfer', createId, context);

// Copy only the shared fields. Destination and discharge details belong to their original kind.
const patientFields = (item: TransferData | DischargeData | CmaWithOriginalBed) => ({
  clinicalEpisodeId: item.clinicalEpisodeId,
  bedName: item.bedName,
  patientName: item.patientName,
  rut: item.rut,
  diagnosis: item.diagnosis,
  specialty: item.specialty,
  age: item.age,
  insurance: item.insurance,
  origin: item.origin,
  isRapanui: item.isRapanui,
  originalData: item.originalData,
});

const fromCma = (
  item: CmaWithOriginalBed,
  record: DailyRecord,
  context?: MovementReclassificationContext
) => ({
  ...patientFields(item),
  movementDate: item.movementDate || record.date,
  admissionDate: item.originalData?.admissionDate,
  bedId: item.originalBedId,
  bedType: '',
  time: item.dischargeTime || '',
  isNested: false,
  movementProvenance: reclassifiedProvenance(item, 'cma', context),
});

const fromMovement = (item: DischargeData | TransferData) => ({
  ...patientFields(item),
  movementDate: item.movementDate,
  admissionDate: item.admissionDate,
  bedId: item.bedId,
  bedType: item.bedType,
  time: item.time,
  isNested: item.isNested,
});

export const buildDischargeFromCma = (
  item: CmaWithOriginalBed,
  record: DailyRecord,
  createId: MovementCreateId,
  context?: MovementReclassificationContext
): DischargeData => ({
  id: stableReclassifiedMovementId(item.id, 'discharge', createId),
  ...fromCma(item, record, context),
  status: 'Vivo',
  dischargeType: DEFAULT_HOME_DISCHARGE_TYPE,
});

export const buildTransferFromCma = (
  item: CmaWithOriginalBed,
  record: DailyRecord,
  createId: MovementCreateId,
  context?: MovementReclassificationContext
): TransferData => ({
  id: stableReclassifiedMovementId(item.id, 'transfer', createId),
  ...fromCma(item, record, context),
  evacuationMethod: '',
  receivingCenter: '',
});

export const buildTransferFromDischarge = (
  item: DischargeData,
  createId: MovementCreateId,
  context?: MovementReclassificationContext
): TransferData => ({
  id: stableReclassifiedMovementId(item.id, 'transfer', createId),
  ...fromMovement(item),
  movementProvenance: reclassifiedProvenance(item, 'discharge', context),
  evacuationMethod: '',
  receivingCenter: '',
});

export const buildDischargeFromTransfer = (
  item: TransferData,
  createId: MovementCreateId,
  context?: MovementReclassificationContext
): DischargeData => ({
  id: stableReclassifiedMovementId(item.id, 'discharge', createId),
  ...fromMovement(item),
  movementProvenance: reclassifiedProvenance(item, 'transfer', context),
  status: 'Vivo',
  dischargeType: DEFAULT_HOME_DISCHARGE_TYPE,
});
