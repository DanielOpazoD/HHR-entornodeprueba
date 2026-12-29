import { BEDS, REGULAR_BEDS } from '@/constants/beds';
import { getActiveTransfers } from '@/domain/movements/movementTombstonePolicy';
import { isUpcEligibleBedId } from '@/shared/census/upcBedPolicy';
import {
  resolveUpcEmailBlockReason,
  resolveUpcReviewReason,
} from '@/shared/census/upcEvaluationPolicy';
import {
  isMaternalAwaitingJointDischargeActive,
  isNeonatalHospitalizationReminderActive,
} from '@/shared/census/neonatalHospitalizationPolicy';
import type { UpcChecklistRecord } from '@/domain/upc/upcContracts';
import type { TransferData } from '@/types/domain/movements';

const BEDS_BY_ID = new Map(BEDS.map(bed => [bed.id, bed]));
const REGULAR_BED_IDS = new Set(REGULAR_BEDS.map(bed => bed.id));
const VALID_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const normalizeToken = (value?: string): string =>
  (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

const isCmaLocationToken = (location?: string): boolean => {
  const value = location ?? '';
  const norm = normalizeToken(value);
  const isCmaService = norm.includes('QUIRURGICAINDIFERENCIADA') && !norm.includes('MEDICO');
  return (
    isCmaService ||
    value
      .split('/')
      .some(segment => /^CMA(?:R[1-4]|N(?:EO)?[12]|H[1-6]C[12])$/.test(normalizeToken(segment)))
  );
};

export interface PreflightBedSubject {
  patientName?: string;
  rut?: string;
  isBlocked?: boolean;
  bedMode?: 'Cama' | 'Cuna';
  specialty?: string;
  pathology?: string;
  location?: string;
  clinicalEpisodeId?: string;
  upcChecklist?: UpcChecklistRecord;
  dischargeVerification?: {
    medicalEpicrisis?: string;
    nursingEpicrisis?: string;
    encounterId?: string;
    registeredAt?: string;
  };
  bedReview?: {
    evidence?: string;
    confirmedBedId?: string;
    fromBedId?: string;
  };
  dischargeReview?: {
    evidence?: string;
  };
  clinicalCrib?: PreflightBedSubject;
}

export interface PreflightCensusRecord {
  date: string;
  beds: Record<string, PreflightBedSubject>;
  transfers?: TransferData[];
}

export type CensusEmailBlockingKind = 'date-mismatch' | 'upc' | 'specialty' | 'transfers';

export interface CensusEmailBlockingTarget {
  kind: 'bed' | 'transfer';
  id: string;
  label: string;
  detail?: string;
}

export interface CensusEmailBlockingIssue {
  kind: CensusEmailBlockingKind;
  message: string;
  items: string[];
  targets?: CensusEmailBlockingTarget[];
}

export interface CensusEmailCompletedEloisaDischargeAlert {
  bedId: string;
  bedName: string;
  patientName: string;
  rut: string;
  registeredAt?: string;
  clinicalCribName?: string;
  clinicalCribPendingEpicrisis?: boolean;
  clinicalCribBothEpicrisisConfirmed?: boolean;
  awaitingJointRnDischarge?: boolean;
}

export interface CensusEmailHospitalizedCmaAlert {
  bedId: string;
  bedName: string;
  patientName: string;
  rut: string;
  diagnosis: string;
  suggestedPhysicalBedId: string | null;
}

export interface CensusEmailConvertedCmaReminderAlert {
  bedId: string;
  bedName: string;
  fromBedId: string;
  patientName: string;
  rut: string;
}

export interface CensusEmailNeonatalBedReminderAlert {
  bedId: string;
  bedName: string;
  fromBedId?: string;
  patientName: string;
  rut: string;
}

export interface CensusEmailAdvisories {
  completedEloisaDischarges: CensusEmailCompletedEloisaDischargeAlert[];
  hospitalizedCmaPatients: CensusEmailHospitalizedCmaAlert[];
  convertedCmaReminders: CensusEmailConvertedCmaReminderAlert[];
  neonatalBedReminders: CensusEmailNeonatalBedReminderAlert[];
  hasAdvisories: boolean;
}

export interface CensusEmailPreflightReport extends CensusEmailAdvisories {
  blockingIssues: CensusEmailBlockingIssue[];
  blockReason: string | null;
}

const getBedDisplayName = (bedId: string): string => BEDS_BY_ID.get(bedId)?.name || bedId;

const isOccupiedBed = (patient?: PreflightBedSubject): patient is PreflightBedSubject =>
  Boolean(patient && !patient.isBlocked && patient.patientName?.trim());

export const isHospitalizedCmaBed = (bedId: string, patient?: PreflightBedSubject): boolean => {
  if (!isOccupiedBed(patient)) return false;
  if (bedId.startsWith('CMA_')) return true;
  if (patient.bedReview?.confirmedBedId === bedId) return false;
  return isCmaLocationToken(patient.location);
};

/** Active reminder on a regular bed that converted from a CMA bed after staying overnight. */
export const isCmaConvertedBedReminderActive = (
  bedId: string,
  patient?: PreflightBedSubject
): boolean =>
  isOccupiedBed(patient) &&
  !bedId.startsWith('CMA_') &&
  Boolean(patient.bedReview?.fromBedId?.startsWith('CMA_'));

export const resolveIncompleteTransferFields = (transfer: TransferData): string[] => {
  const missing: string[] = [];
  const time = String(transfer.time || '').trim();
  if (!VALID_TIME_RE.test(time)) {
    missing.push('hora');
  }
  const method = String(transfer.evacuationMethod || '').trim();
  if (!method) {
    missing.push('vía de evacuación');
  } else if (method === 'Otro' && !String(transfer.evacuationMethodOther || '').trim()) {
    missing.push('detalle de vía');
  }
  const center = String(transfer.receivingCenter || '').trim();
  if (!center) {
    missing.push('centro receptor');
  } else if (
    (center === 'Otro' || center === 'Extrasistema') &&
    !String(transfer.receivingCenterOther || '').trim()
  ) {
    missing.push('detalle de centro');
  }
  if (method && method !== 'Aerocardal' && !String(transfer.transferEscort || '').trim()) {
    missing.push('acompañante');
  }
  return missing;
};

export const resolveCensusEmailBlockingIssues = (
  record: PreflightCensusRecord | null,
  date: string
): CensusEmailBlockingIssue[] => {
  if (!record) return [];
  if (record.date !== date) {
    return [
      {
        kind: 'date-mismatch',
        message: 'El censo cambió de fecha. Revisa el día antes de enviar.',
        items: [],
      },
    ];
  }

  const issues: CensusEmailBlockingIssue[] = [];

  const upcReason = resolveUpcEmailBlockReason(record, date);
  if (upcReason) {
    const upcTargets: CensusEmailBlockingTarget[] = [];
    for (const [bedId, patient] of Object.entries(record.beds || {})) {
      if (!isUpcEligibleBedId(bedId)) continue;
      if (
        patient.patientName?.trim() &&
        resolveUpcReviewReason(patient.upcChecklist, bedId, date)
      ) {
        upcTargets.push({ kind: 'bed', id: bedId, label: getBedDisplayName(bedId) });
      }
      if (
        patient.clinicalCrib?.patientName?.trim() &&
        resolveUpcReviewReason(patient.clinicalCrib.upcChecklist, bedId, date)
      ) {
        upcTargets.push({
          kind: 'bed',
          id: bedId,
          label: `${getBedDisplayName(bedId)} (cuna)`,
        });
      }
    }
    issues.push({
      kind: 'upc',
      message: upcReason,
      items: upcTargets.map(target => target.label),
      targets: upcTargets,
    });
  }

  // Occupied non-crib beds must have an assigned medical specialty.
  // Cribs (bedMode === 'Cuna' and clinicalCrib sub-rows) are always Pediatrics and never block.
  const missingSpecialtyBeds: string[] = [];
  const missingSpecialtyTargets: CensusEmailBlockingTarget[] = [];
  for (const [bedId, patient] of Object.entries(record.beds || {})) {
    if (!isOccupiedBed(patient)) continue;
    if (patient.bedMode === 'Cuna') continue;
    if (!String(patient.specialty || '').trim()) {
      const label = getBedDisplayName(bedId);
      missingSpecialtyBeds.push(label);
      missingSpecialtyTargets.push({ kind: 'bed', id: bedId, label });
    }
  }
  if (missingSpecialtyBeds.length > 0) {
    issues.push({
      kind: 'specialty',
      items: missingSpecialtyBeds,
      targets: missingSpecialtyTargets,
      message: `Envío bloqueado: asigna especialidad médica en ${missingSpecialtyBeds.join(', ')}.`,
    });
  }

  const activeTransfers = getActiveTransfers(record.transfers);
  const incompleteTransfers: string[] = [];
  const incompleteTransferTargets: CensusEmailBlockingTarget[] = [];
  for (const transfer of activeTransfers) {
    const missing = resolveIncompleteTransferFields(transfer);
    if (missing.length > 0) {
      const label =
        transfer.bedName?.trim() ||
        transfer.bedId?.trim() ||
        transfer.patientName?.trim() ||
        'Traslado';
      incompleteTransfers.push(`${label} (${missing.join(', ')})`);
      incompleteTransferTargets.push({
        kind: 'transfer',
        id: transfer.id,
        label,
        detail: missing.join(', '),
      });
    }
  }
  if (incompleteTransfers.length > 0) {
    issues.push({
      kind: 'transfers',
      items: incompleteTransfers,
      targets: incompleteTransferTargets,
      message: `Envío bloqueado: completa los traslados del día en ${incompleteTransfers.join(', ')}.`,
    });
  }

  return issues;
};

export const formatCensusEmailBlockReason = (issues: CensusEmailBlockingIssue[]): string | null => {
  if (issues.length === 0) return null;
  if (issues.length === 1) return issues[0]!.message;
  const parts = issues.map(issue =>
    issue.message.replace(/^Envío bloqueado:\s*/i, '').replace(/\.$/, '')
  );
  return `Envío bloqueado: ${parts.join(' · ')}.`;
};

/** Single source of truth for client and Cloud Function census email blocking gates. */
export const resolveCensusEmailBlockReason = (
  record: PreflightCensusRecord | null,
  date: string
): string | null => formatCensusEmailBlockReason(resolveCensusEmailBlockingIssues(record, date));

export const resolveCensusEmailAdvisories = (
  record: PreflightCensusRecord | null
): CensusEmailAdvisories => {
  if (!record) {
    return {
      completedEloisaDischarges: [],
      hospitalizedCmaPatients: [],
      convertedCmaReminders: [],
      neonatalBedReminders: [],
      hasAdvisories: false,
    };
  }

  const completedEloisaDischarges: CensusEmailCompletedEloisaDischargeAlert[] = [];
  const hospitalizedCmaPatients: CensusEmailHospitalizedCmaAlert[] = [];
  const convertedCmaReminders: CensusEmailConvertedCmaReminderAlert[] = [];
  const neonatalBedReminders: CensusEmailNeonatalBedReminderAlert[] = [];

  for (const [bedId, patient] of Object.entries(record.beds || {})) {
    if (!isOccupiedBed(patient)) continue;
    const bedName = getBedDisplayName(bedId);
    const patientName = patient.patientName!.trim();
    const rut = String(patient.rut || '').trim();

    const dv = patient.dischargeVerification;
    const episodeMatches =
      !dv?.encounterId ||
      !patient.clinicalEpisodeId ||
      dv.encounterId === patient.clinicalEpisodeId;
    const hasCompletedEpicrisis = Boolean(
      episodeMatches && dv?.medicalEpicrisis === 'confirmed' && dv?.nursingEpicrisis === 'confirmed'
    );
    const awaitingJoint = isMaternalAwaitingJointDischargeActive(patient);
    if (hasCompletedEpicrisis || awaitingJoint) {
      const crib = patient.clinicalCrib;
      const cribName = crib?.patientName?.trim() || '';
      const cribDv = crib?.dischargeVerification;
      const cribEpisodeMatches =
        !cribDv?.encounterId ||
        !crib?.clinicalEpisodeId ||
        cribDv.encounterId === crib.clinicalEpisodeId;
      const cribBothConfirmed = Boolean(
        cribName &&
        cribEpisodeMatches &&
        cribDv?.medicalEpicrisis === 'confirmed' &&
        cribDv?.nursingEpicrisis === 'confirmed'
      );
      completedEloisaDischarges.push({
        bedId,
        bedName,
        patientName,
        rut,
        ...(hasCompletedEpicrisis && dv?.registeredAt ? { registeredAt: dv.registeredAt } : {}),
        ...(cribName
          ? {
              clinicalCribName: cribName,
              clinicalCribBothEpicrisisConfirmed: cribBothConfirmed,
              clinicalCribPendingEpicrisis: !cribBothConfirmed,
            }
          : {}),
        ...(awaitingJoint ? { awaitingJointRnDischarge: true } : {}),
      });
    }

    if (isHospitalizedCmaBed(bedId, patient)) {
      const candidatePhysical = bedId.startsWith('CMA_') ? bedId.slice(4) : null;
      const candidateSlot = candidatePhysical ? record.beds[candidatePhysical] : undefined;
      const suggestedPhysicalBedId =
        candidatePhysical &&
        REGULAR_BED_IDS.has(candidatePhysical) &&
        !candidateSlot?.isBlocked &&
        !candidateSlot?.patientName?.trim() &&
        !candidateSlot?.clinicalCrib?.patientName?.trim()
          ? candidatePhysical
          : null;
      hospitalizedCmaPatients.push({
        bedId,
        bedName,
        patientName,
        rut,
        diagnosis: String(patient.pathology || '').trim(),
        suggestedPhysicalBedId,
      });
    } else if (isCmaConvertedBedReminderActive(bedId, patient)) {
      convertedCmaReminders.push({
        bedId,
        bedName,
        fromBedId: patient.bedReview!.fromBedId!,
        patientName,
        rut,
      });
    } else if (isNeonatalHospitalizationReminderActive(bedId, patient)) {
      neonatalBedReminders.push({
        bedId,
        bedName,
        fromBedId: patient.bedReview?.fromBedId,
        patientName,
        rut,
      });
    }
  }

  return {
    completedEloisaDischarges,
    hospitalizedCmaPatients,
    convertedCmaReminders,
    neonatalBedReminders,
    hasAdvisories:
      completedEloisaDischarges.length > 0 ||
      hospitalizedCmaPatients.length > 0 ||
      convertedCmaReminders.length > 0 ||
      neonatalBedReminders.length > 0,
  };
};

export const resolveCensusEmailPreflight = (
  record: PreflightCensusRecord | null,
  date: string
): CensusEmailPreflightReport => {
  const blockingIssues = resolveCensusEmailBlockingIssues(record, date);
  const advisories = resolveCensusEmailAdvisories(record);
  return {
    blockingIssues,
    blockReason: formatCensusEmailBlockReason(blockingIssues),
    ...advisories,
  };
};
