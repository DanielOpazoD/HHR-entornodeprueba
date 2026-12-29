import React, { useMemo, useState } from 'react';
import clsx from 'clsx';
import {
  AlertTriangle,
  BedDouble,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  Mail,
  Send,
} from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { Time24Input } from '@/components/ui/Time24Input';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { REGULAR_BEDS } from '@/constants/beds';
import { CensusManager } from '@/domain/CensusManager';
import { useAuth } from '@/context/AuthContext';
import {
  useDailyRecordPersistenceActions,
  useDailyRecordRecord,
} from '@/context/DailyRecordContext';
import type { CensusEmailPreSendReviewState } from '@/context/CensusContext';
import { buildMovePatientPatches } from '@/hooks/controllers/bedManagementPatchController';
import { useCMA } from '@/features/census/hooks/useCMA';
import { usePatientDischarges } from '@/features/census/hooks/usePatientDischarges';
import { buildRayenReviewOwnerKey } from '@/features/rayen-import/census-status';
import {
  resolveCensusEmailPreflight,
  type CensusEmailCompletedEloisaDischargeAlert,
  type CensusEmailHospitalizedCmaAlert,
} from '@/shared/census/censusEmailPreflightPolicy';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { PatientData } from '@/types/domain/patient';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { formatDateDDMMYYYY, formatDateTimeCL } from '@/utils/dateDisplayUtils';

export interface CensusEmailPreSendModalProps {
  isOpen: boolean;
  date: string;
  review: CensusEmailPreSendReviewState;
}

type CmaDecisionMode = 'none' | 'discharged' | 'hospitalized';
type CmaDischargeKind = 'cma' | 'hospital';

interface CmaCardDraft {
  mode: CmaDecisionMode;
  dischargeKind: CmaDischargeKind;
  dischargeDate: string;
  dischargeTime: string;
  targetBedId: string;
  error?: string;
}

interface EloisaDischargeDraft {
  open: boolean;
  dischargeDate: string;
  dischargeTime: string;
  error?: string;
}

const VALID_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const buildDefaultEloisaDischargeDraft = (
  item: CensusEmailCompletedEloisaDischargeAlert,
  date: string
): EloisaDischargeDraft => {
  const registeredMs = item.registeredAt ? Date.parse(item.registeredAt) : Number.NaN;
  const stamp = Number.isFinite(registeredMs)
    ? calendarStampInClinicalTimeZone(new Date(registeredMs))
    : calendarStampInClinicalTimeZone();
  return {
    open: false,
    dischargeDate: Number.isFinite(registeredMs) ? stamp.iso : date,
    dischargeTime: stamp.hhmm,
  };
};

const isRegularBedFree = (slot?: PatientData): boolean =>
  !slot?.isBlocked && !slot?.patientName?.trim() && !slot?.clinicalCrib?.patientName?.trim();

const groupRegularBedsBySector = (
  record: DailyRecord
): Array<{ label: string; beds: Array<{ id: string; name: string }> }> => {
  const freeBeds = REGULAR_BEDS.filter(bed => isRegularBedFree(record.beds[bed.id]));
  const sectors = [
    {
      label: 'Intermedios (UTI)',
      beds: freeBeds.filter(bed => bed.id.startsWith('R')),
    },
    {
      label: 'Neonatología',
      beds: freeBeds.filter(bed => bed.id.startsWith('NEO')),
    },
    {
      label: 'Hospitalización',
      beds: freeBeds.filter(bed => bed.id.startsWith('H')),
    },
  ];
  return sectors.filter(sector => sector.beds.length > 0);
};

const buildDefaultDraft = (
  item: CensusEmailHospitalizedCmaAlert,
  date: string,
  firstFreeBedId: string
): CmaCardDraft => ({
  mode: 'none',
  dischargeKind: 'cma',
  dischargeDate: date,
  dischargeTime: calendarStampInClinicalTimeZone().hhmm,
  targetBedId: item.suggestedPhysicalBedId || firstFreeBedId,
});

export const CensusEmailPreSendModal: React.FC<CensusEmailPreSendModalProps> = ({
  isOpen,
  date,
  review,
}) => {
  const record = useDailyRecordRecord();
  const { patchRecord, saveAndUpdate } = useDailyRecordPersistenceActions();
  const { currentUser } = useAuth();
  const { addDischarge } = usePatientDischarges(record, saveAndUpdate, undefined, patchRecord);
  const { addCMA } = useCMA(record, patchRecord);

  const [drafts, setDrafts] = useState<Record<string, CmaCardDraft>>({});
  const [eloisaDrafts, setEloisaDrafts] = useState<Record<string, EloisaDischargeDraft>>({});
  const [busyBedId, setBusyBedId] = useState<string | null>(null);
  const [recentActions, setRecentActions] = useState<string[]>([]);

  const preflight = useMemo(() => resolveCensusEmailPreflight(record, date), [record, date]);
  const freeBedSectors = useMemo(() => (record ? groupRegularBedsBySector(record) : []), [record]);
  const firstFreeBedId = freeBedSectors[0]?.beds[0]?.id ?? '';

  const getDraft = (item: CensusEmailHospitalizedCmaAlert): CmaCardDraft =>
    drafts[item.bedId] ?? buildDefaultDraft(item, date, firstFreeBedId);

  const getEloisaDraft = (item: CensusEmailCompletedEloisaDischargeAlert): EloisaDischargeDraft =>
    eloisaDrafts[item.bedId] ?? buildDefaultEloisaDischargeDraft(item, date);

  const updateEloisaDraft = (
    item: CensusEmailCompletedEloisaDischargeAlert,
    patch: Partial<EloisaDischargeDraft>
  ): void => {
    setEloisaDrafts(current => {
      const base = current[item.bedId] ?? buildDefaultEloisaDischargeDraft(item, date);
      return {
        ...current,
        [item.bedId]: { ...base, ...patch, error: patch.error },
      };
    });
  };

  const handleRegisterEloisaDischarge = async (
    item: CensusEmailCompletedEloisaDischargeAlert
  ): Promise<void> => {
    if (!record || busyBedId) return;
    const patient = record.beds[item.bedId];
    if (!patient?.patientName?.trim()) return;
    const draft = getEloisaDraft(item);
    const time = draft.dischargeTime.trim();
    if (!VALID_TIME_RE.test(time)) {
      updateEloisaDraft(item, { error: 'Ingresa una hora válida en formato 24h (HH:mm).' });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.dischargeDate)) {
      updateEloisaDraft(item, { error: 'Selecciona una fecha válida.' });
      return;
    }
    setBusyBedId(item.bedId);
    try {
      const hasOccupiedCrib = Boolean(patient.clinicalCrib?.patientName?.trim());
      const saved = await addDischarge(item.bedId, {
        status: 'Vivo',
        type: 'Domicilio (Habitual)',
        time,
        movementDate: draft.dischargeDate,
        ...(hasOccupiedCrib ? { dischargeTarget: 'mother' as const } : {}),
      });
      if (!saved) {
        updateEloisaDraft(item, { error: 'No se pudo registrar el alta en el censo.' });
        return;
      }
      setRecentActions(prev => [
        ...prev,
        `Alta hospitalaria registrada para ${item.patientName} (${formatDateDDMMYYYY(draft.dischargeDate)} ${time})${hasOccupiedCrib ? ' · cuna RN conservada' : ''}.`,
      ]);
      setEloisaDrafts(current => {
        const next = { ...current };
        delete next[item.bedId];
        return next;
      });
    } finally {
      setBusyBedId(null);
    }
  };

  const updateDraft = (
    item: CensusEmailHospitalizedCmaAlert,
    patch: Partial<CmaCardDraft>
  ): void => {
    setDrafts(current => {
      const base = current[item.bedId] ?? buildDefaultDraft(item, date, firstFreeBedId);
      return {
        ...current,
        [item.bedId]: { ...base, ...patch, error: patch.error },
      };
    });
  };

  const handleRegisterCmaDischarge = async (
    item: CensusEmailHospitalizedCmaAlert
  ): Promise<void> => {
    if (!record || busyBedId) return;
    const patient = record.beds[item.bedId];
    if (!patient?.patientName?.trim()) return;
    const draft = getDraft(item);
    const time = draft.dischargeTime.trim();
    if (!VALID_TIME_RE.test(time)) {
      updateDraft(item, { error: 'Ingresa una hora válida en formato 24h (HH:mm).' });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.dischargeDate)) {
      updateDraft(item, { error: 'Selecciona una fecha válida.' });
      return;
    }

    setBusyBedId(item.bedId);
    try {
      const hasOccupiedCrib = Boolean(patient.clinicalCrib?.patientName?.trim());
      if (draft.dischargeKind === 'cma') {
        if (hasOccupiedCrib) {
          updateDraft(item, {
            error:
              'Este paciente tiene una cuna RN activa; selecciona «Alta hospitalaria» para conservar la cuna.',
          });
          return;
        }
        const cmaPayload = CensusManager.formatCMAData(patient, item.bedId);
        const saved = await addCMA({
          ...cmaPayload,
          dischargeTime: time,
        });
        if (!saved) {
          updateDraft(item, { error: 'No se pudo registrar el egreso CMA en el censo.' });
          return;
        }
        setRecentActions(prev => [
          ...prev,
          `Egreso CMA registrado para ${item.patientName} (${formatDateDDMMYYYY(date)} ${time}).`,
        ]);
      } else {
        const saved = await addDischarge(item.bedId, {
          status: 'Vivo',
          type: 'Domicilio (Habitual)',
          time,
          movementDate: draft.dischargeDate,
          ...(hasOccupiedCrib ? { dischargeTarget: 'mother' as const } : {}),
        });
        if (!saved) {
          updateDraft(item, { error: 'No se pudo registrar el alta hospitalaria.' });
          return;
        }
        setRecentActions(prev => [
          ...prev,
          `Alta hospitalaria registrada para ${item.patientName} (${formatDateDDMMYYYY(draft.dischargeDate)} ${time})${hasOccupiedCrib ? ' · cuna RN conservada' : ''}.`,
        ]);
      }
      setDrafts(current => {
        const next = { ...current };
        delete next[item.bedId];
        return next;
      });
    } finally {
      setBusyBedId(null);
    }
  };

  const handleConvertCmaToHospitalized = async (
    item: CensusEmailHospitalizedCmaAlert
  ): Promise<void> => {
    if (!record || busyBedId) return;
    const sourcePatient = record.beds[item.bedId];
    if (!sourcePatient?.patientName?.trim()) return;
    const draft = getDraft(item);
    const targetBedId = draft.targetBedId;
    if (!targetBedId) {
      updateDraft(item, { error: 'No hay camas de hospitalización libres disponibles.' });
      return;
    }
    const targetSlot = record.beds[targetBedId];
    if (!isRegularBedFree(targetSlot)) {
      updateDraft(item, { error: 'La cama seleccionada ya no está disponible. Elige otra.' });
      return;
    }

    setBusyBedId(item.bedId);
    try {
      const movePatches = buildMovePatientPatches(record, item.bedId, targetBedId);
      const movedPatient = movePatches[`beds.${targetBedId}`] as PatientData | undefined;
      if (!movedPatient) {
        updateDraft(item, { error: 'No se pudo preparar el traslado de cama.' });
        return;
      }
      const actorName = currentUser?.displayName || currentUser?.email || 'Equipo clínico';
      const actorId = currentUser?.uid || currentUser?.email || 'session';
      const fromBedTag = item.bedId.startsWith('CMA_') ? item.bedId : `CMA_${item.bedId}`;
      const reviewedPatient: PatientData = {
        ...movedPatient,
        bedReview: {
          day: record.date,
          validThrough: record.date,
          at: new Date().toISOString(),
          by: actorName,
          actorId,
          episode: movedPatient.clinicalEpisodeId || `cma-stay:${item.bedId}:${record.date}`,
          ownerKey: buildRayenReviewOwnerKey(movedPatient),
          evidence: 'cma-overnight-stay',
          runId: record.rayenSync?.runId || 'census-email-preflight',
          confirmedBedId: targetBedId,
          fromBedId: fromBedTag,
          summary: `Paciente CMA pernocta en ${targetBedId} · avisar cambio de tipo de cama en Gestión de Camas`,
        },
      };
      await patchRecord({
        ...movePatches,
        [`beds.${targetBedId}`]: reviewedPatient,
      } as DailyRecordPatch);
      setRecentActions(prev => [
        ...prev,
        `${item.patientName} pasó a cama ${targetBedId} (recordatorio activo para avisar cambio CMA en Gestión de Camas).`,
      ]);
      setDrafts(current => {
        const next = { ...current };
        delete next[item.bedId];
        return next;
      });
    } catch {
      updateDraft(item, { error: 'No se pudo mover al paciente a cama de hospitalización.' });
    } finally {
      setBusyBedId(null);
    }
  };

  const canConfirmSend = !busyBedId && !preflight.blockReason;

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={review.onCancel}
      title={review.repeat ? 'Envío anterior sin confirmar' : 'Revisión previa al envío de censo'}
      icon={<Mail size={16} />}
      size="lg"
      headerIconColor="text-teal-700"
      bodyClassName="space-y-4 p-4"
    >
      {review.repeat && (
        <div
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          Revisa <strong>Enviados</strong> antes de continuar. El correo anterior podría haber
          llegado.
        </div>
      )}

      {/* Non-blocking alert 1: Completed medical & nursing discharges in Eloísa still pending in Gestión de Camas */}
      {preflight.completedEloisaDischarges.length > 0 && (
        <section
          aria-label="Egresos completos pendientes en Gestión de Camas"
          className="rounded-lg border border-sky-200 bg-sky-50/70 p-3"
        >
          <div className="flex items-start gap-2">
            <ClipboardCheck size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-sky-700" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="text-xs font-semibold text-sky-900">
                Egreso médico y de enfermería completos en Eloísa (pendientes en Gestión de Camas)
              </p>
              <p className="text-xs text-sky-800/90">
                Aviso no bloqueante: estos pacientes ya registran ambas altas en Eloísa pero siguen
                activos en Gestión de Camas.
              </p>
              <ul className="space-y-1.5 pt-0.5 text-xs text-slate-800">
                {preflight.completedEloisaDischarges.map(item => {
                  const eDraft = getEloisaDraft(item);
                  const isBusy = busyBedId === item.bedId;
                  return (
                    <li
                      key={item.bedId}
                      data-testid={`eloisa-discharge-card-${item.bedId}`}
                      className="space-y-2 rounded bg-white/90 px-2.5 py-1.5 ring-1 ring-sky-200/80"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-medium">
                            <span className="font-semibold tabular-nums text-sky-900">
                              {item.bedName}
                            </span>{' '}
                            · {item.patientName}
                          </span>
                          {item.registeredAt && (
                            <span className="ml-2 text-[11px] tabular-nums text-slate-500">
                              Alta médica {formatDateTimeCL(item.registeredAt)}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            updateEloisaDraft(item, { open: !eDraft.open, error: undefined })
                          }
                          className={clsx(
                            'rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                            eDraft.open
                              ? 'bg-sky-700 text-white'
                              : 'border border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100'
                          )}
                        >
                          {eDraft.open ? 'Ocultar' : 'Registrar alta'}
                        </button>
                      </div>

                      {eDraft.open && (
                        <div className="space-y-1.5 border-t border-sky-100 pt-2">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_110px_auto] sm:items-end">
                            <label className="block space-y-1">
                              <span className="text-[11px] font-medium text-slate-600">Fecha</span>
                              <input
                                type="date"
                                aria-label={`Fecha de alta Eloísa de ${item.patientName}`}
                                value={eDraft.dischargeDate}
                                onChange={event =>
                                  updateEloisaDraft(item, {
                                    dischargeDate: event.target.value,
                                    error: undefined,
                                  })
                                }
                                className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs tabular-nums text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                              />
                            </label>
                            <label className="block space-y-1">
                              <span className="text-[11px] font-medium text-slate-600">
                                Hora (24h)
                              </span>
                              <Time24Input
                                aria-label={`Hora de alta Eloísa de ${item.patientName}`}
                                value={eDraft.dischargeTime}
                                onValueChange={value =>
                                  updateEloisaDraft(item, {
                                    dischargeTime: value,
                                    error: undefined,
                                  })
                                }
                                className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs tabular-nums text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                              />
                            </label>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRegisterEloisaDischarge(item)}
                              className={buttonClassName('primary', 'sm', 'h-8')}
                            >
                              {isBusy ? (
                                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                              ) : null}
                              Confirmar alta
                            </button>
                          </div>
                          {eDraft.error && (
                            <p role="alert" className="text-xs text-red-700">
                              {eDraft.error}
                            </p>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </section>
      )}

      {/* Non-blocking interactive alert 2: Hospitalized CMA patients */}
      {preflight.hospitalizedCmaPatients.length > 0 && (
        <section
          aria-label="Pacientes CMA aún hospitalizados"
          className="space-y-2.5 rounded-lg border border-amber-200 bg-amber-50/60 p-3"
        >
          <div className="flex items-start gap-2">
            <BedDouble size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-700" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-amber-950">
                Pacientes CMA que figuran hospitalizados
              </p>
              <p className="text-xs text-amber-900/90">
                ¿Siguen realmente hospitalizados? Puedes registrar su alta con fecha y hora o
                pasarlos a cama de hospitalización si pernoctan por decisión clínica.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            {preflight.hospitalizedCmaPatients.map(item => {
              const draft = getDraft(item);
              const isBusy = busyBedId === item.bedId;
              return (
                <div
                  key={item.bedId}
                  data-testid={`cma-presend-card-${item.bedId}`}
                  className="space-y-2 rounded-lg border border-slate-200 bg-white p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800">
                        <span className="mr-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-amber-900">
                          {item.bedName}
                        </span>
                        {item.patientName}
                      </p>
                      {item.diagnosis && (
                        <p className="mt-0.5 truncate text-[11px] text-slate-500">
                          {item.diagnosis}
                        </p>
                      )}
                    </div>
                    <div
                      role="group"
                      aria-label={`Estado actual de ${item.patientName}`}
                      className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs"
                    >
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          updateDraft(item, {
                            mode: draft.mode === 'discharged' ? 'none' : 'discharged',
                            error: undefined,
                          })
                        }
                        className={clsx(
                          'rounded px-2 py-1 text-xs font-medium transition-colors',
                          draft.mode === 'discharged'
                            ? 'bg-teal-700 text-white'
                            : 'text-slate-700 hover:bg-white'
                        )}
                      >
                        Fue dado de alta
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          updateDraft(item, {
                            mode: draft.mode === 'hospitalized' ? 'none' : 'hospitalized',
                            error: undefined,
                          })
                        }
                        className={clsx(
                          'rounded px-2 py-1 text-xs font-medium transition-colors',
                          draft.mode === 'hospitalized'
                            ? 'bg-amber-600 text-white'
                            : 'text-slate-700 hover:bg-white'
                        )}
                      >
                        Permanece hospitalizado
                      </button>
                    </div>
                  </div>

                  {draft.mode === 'discharged' && (
                    <div className="space-y-2.5 border-t border-slate-100 pt-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-medium text-slate-600">
                          Registrar como
                        </span>
                        <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => updateDraft(item, { dischargeKind: 'cma' })}
                            className={clsx(
                              'rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                              draft.dischargeKind === 'cma'
                                ? 'bg-white text-teal-800 shadow-sm ring-1 ring-slate-200'
                                : 'text-slate-600 hover:text-slate-800'
                            )}
                          >
                            Egreso CMA
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => updateDraft(item, { dischargeKind: 'hospital' })}
                            className={clsx(
                              'rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                              draft.dischargeKind === 'hospital'
                                ? 'bg-white text-teal-800 shadow-sm ring-1 ring-slate-200'
                                : 'text-slate-600 hover:text-slate-800'
                            )}
                          >
                            Alta hospitalaria
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_110px_auto] sm:items-end">
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-slate-600">Fecha</span>
                          <input
                            type="date"
                            aria-label={`Fecha de alta de ${item.patientName}`}
                            value={draft.dischargeKind === 'cma' ? date : draft.dischargeDate}
                            disabled={draft.dischargeKind === 'cma' || isBusy}
                            onChange={event =>
                              updateDraft(item, {
                                dischargeDate: event.target.value,
                                error: undefined,
                              })
                            }
                            className={clsx(
                              'h-9 w-full rounded-md border border-slate-300 px-2.5 text-xs tabular-nums focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600',
                              draft.dischargeKind === 'cma'
                                ? 'cursor-not-allowed bg-slate-50 text-slate-500'
                                : 'bg-white text-slate-800'
                            )}
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-slate-600">Hora (24h)</span>
                          <Time24Input
                            aria-label={`Hora de alta de ${item.patientName}`}
                            value={draft.dischargeTime}
                            onValueChange={value =>
                              updateDraft(item, { dischargeTime: value, error: undefined })
                            }
                            className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs tabular-nums text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                          />
                        </label>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRegisterCmaDischarge(item)}
                          className={buttonClassName('primary', 'sm', 'h-9')}
                        >
                          {isBusy ? (
                            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                          ) : null}
                          Ejecutar alta
                        </button>
                      </div>
                      {draft.dischargeKind === 'cma' && (
                        <p className="text-[11px] text-slate-500">
                          Egreso CMA se registra en el día del censo ({formatDateDDMMYYYY(date)});
                          para registrar otra fecha selecciona <strong>Alta hospitalaria</strong>.
                        </p>
                      )}
                    </div>
                  )}

                  {draft.mode === 'hospitalized' && (
                    <div className="space-y-2.5 border-t border-slate-100 pt-2.5">
                      <p className="flex items-start gap-1.5 rounded bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                        <AlertTriangle size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
                        <span>
                          Al pernoctar por decisión clínica deja de ser CMA. Se pasará a cama de
                          hospitalización y quedará una alarma visual para avisar el cambio de tipo
                          de cama en Gestión de Camas.
                        </span>
                      </p>

                      {freeBedSectors.length === 0 ? (
                        <p className="text-xs text-red-700">
                          No hay camas de hospitalización libres en este momento. Libera una cama
                          antes de convertir este paciente.
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-600">
                              Cama de hospitalización destino
                            </span>
                            <select
                              aria-label={`Cama destino para ${item.patientName}`}
                              value={draft.targetBedId}
                              onChange={event =>
                                updateDraft(item, {
                                  targetBedId: event.target.value,
                                  error: undefined,
                                })
                              }
                              className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                            >
                              {freeBedSectors.map(sector => (
                                <optgroup key={sector.label} label={sector.label}>
                                  {sector.beds.map(bed => (
                                    <option key={bed.id} value={bed.id}>
                                      {bed.name}
                                      {bed.id === item.suggestedPhysicalBedId
                                        ? ' (cama física sugerida)'
                                        : ''}
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                            </select>
                          </label>
                          <button
                            type="button"
                            disabled={isBusy || !draft.targetBedId}
                            onClick={() => void handleConvertCmaToHospitalized(item)}
                            className={buttonClassName('primary', 'sm', 'h-9')}
                          >
                            {isBusy ? (
                              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                            ) : null}
                            Pasar a hospitalización
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {draft.error && (
                    <p role="alert" className="text-xs text-red-700">
                      {draft.error}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Non-blocking alert 3: Persistent reminder for CMA patients converted to inpatient beds */}
      {preflight.convertedCmaReminders.length > 0 && (
        <section
          aria-label="Recordatorio cambio de cama CMA en Gestión de Camas"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle
              size={15}
              aria-hidden="true"
              className="mt-0.5 shrink-0 text-amber-700"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs font-semibold text-amber-950">
                Recordatorio Gestión de Camas · Cambio de tipo de cama (CMA → Hospitalización)
              </p>
              <ul className="space-y-1 text-xs text-amber-900">
                {preflight.convertedCmaReminders.map(item => (
                  <li key={item.bedId}>
                    <span className="font-semibold tabular-nums">{item.bedName}</span> ·{' '}
                    {item.patientName}{' '}
                    <span className="text-[11px] text-amber-800">
                      (ingresó en {item.fromBedId.replace(/^CMA_/, 'CMA ')})
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {recentActions.length > 0 && (
        <div
          role="status"
          className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900"
        >
          {recentActions.map((msg, idx) => (
            <p key={idx} className="flex items-center gap-1.5">
              <CheckCircle2 size={13} aria-hidden="true" className="shrink-0 text-emerald-700" />
              <span>{msg}</span>
            </p>
          ))}
        </div>
      )}

      {preflight.blockReason && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
        >
          {preflight.blockReason}
        </div>
      )}

      {/* Compact confirmation summary */}
      <div className="space-y-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-slate-800">
            Censo del <span className="tabular-nums">{formatDateDDMMYYYY(date)}</span>
          </span>
          {review.testMode && (
            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
              Modo prueba
            </span>
          )}
        </div>
        <p className="text-[11px] text-slate-600">
          Destinatarios: <span className="text-slate-800">{review.recipients.join(', ')}</span>
        </p>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={review.onCancel}
          disabled={Boolean(busyBedId)}
          className={buttonClassName('ghost', 'sm')}
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={review.onConfirm}
          disabled={!canConfirmSend}
          className={buttonClassName('primary', 'sm')}
        >
          <Send size={14} aria-hidden="true" />
          {review.repeat ? 'Ya revisé, reenviar' : 'Confirmar y enviar'}
        </button>
      </div>
    </BaseModal>
  );
};
