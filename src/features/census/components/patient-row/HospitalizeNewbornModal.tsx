import React, { useMemo, useState } from 'react';
import { AlertTriangle, BedDouble, Clock, Loader2 } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { REGULAR_BEDS } from '@/constants/beds';
import { useAuth } from '@/context/AuthContext';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import {
  useDailyRecordRecordReader,
  useOptionalDailyRecordPatch,
} from '@/context/useDailyRecordScopedActions';
import { buildRayenReviewOwnerKey } from '@/features/rayen-import/census-status';
import {
  buildNeonatalHospitalizedPatient,
  formatClinicalInstantISO,
  formatClinicalLocalDateTime,
  resolveClinicalWallClockInstants,
} from '@/shared/census/neonatalHospitalizationPolicy';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { PatientData } from '@/types/domain/patient';
import { readClinicalTimestamp } from '@/utils/clinicalTimeZone';

export interface HospitalizeNewbornModalProps {
  isOpen: boolean;
  onClose: () => void;
  patient: PatientData;
  /** Current bed (standalone crib) or mother's bed (nested crib). */
  sourceBedId: string;
  /** True when the newborn is currently nested inside `mother.clinicalCrib` and needs a free bed. */
  isNestedCrib: boolean;
  censusDate: string;
  /** Handler for standalone crib conversion in-place on `sourceBedId`. */
  onSaveStandalone?: (fields: Partial<PatientData>) => Promise<unknown> | unknown;
}

const isRegularBedFree = (slot?: PatientData): boolean =>
  Boolean(
    !slot ||
    (!slot.isBlocked && !slot.patientName?.trim() && !slot.clinicalCrib?.patientName?.trim())
  );

export const HospitalizeNewbornModal: React.FC<HospitalizeNewbornModalProps> = ({
  isOpen,
  onClose,
  patient,
  sourceBedId,
  isNestedCrib,
  censusDate,
  onSaveStandalone,
}) => {
  const { currentUser } = useAuth();
  const liveRecord = useDailyRecordRecord();
  const readRecord = useDailyRecordRecordReader();
  const patchRecord = useOptionalDailyRecordPatch();

  const freeBeds = useMemo(() => {
    if (!isNestedCrib) return [];
    const beds = liveRecord?.beds ?? readRecord?.()?.beds;
    return REGULAR_BEDS.filter(bed => isRegularBedFree(beds?.[bed.id]));
  }, [isNestedCrib, liveRecord?.beds, readRecord]);

  const [selectedBedId, setSelectedBedId] = useState<string>(() =>
    isNestedCrib ? (freeBeds[0]?.id ?? '') : sourceBedId
  );
  const [timeMode, setTimeMode] = useState<'now' | 'custom'>('now');
  const [customLocalTime, setCustomLocalTime] = useState<string>(() =>
    formatClinicalLocalDateTime()
  );
  const [selectedDstIso, setSelectedDstIso] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const customCandidates = useMemo(
    () => (timeMode === 'custom' ? resolveClinicalWallClockInstants(customLocalTime) : []),
    [timeMode, customLocalTime]
  );

  const effectiveBedId = isNestedCrib
    ? freeBeds.some(bed => bed.id === selectedBedId)
      ? selectedBedId
      : (freeBeds[0]?.id ?? '')
    : sourceBedId;

  const resolveEffectiveAt = (now: Date): { iso?: string; validationError?: string } => {
    const iso =
      timeMode === 'now'
        ? formatClinicalInstantISO(now)
        : customCandidates.length === 1
          ? customCandidates[0]
          : customCandidates.length > 1
            ? selectedDstIso || undefined
            : undefined;
    if (!iso) {
      return {
        validationError:
          customCandidates.length > 1
            ? 'Selecciona cuál de las dos ocurrencias horarias corresponde (cambio de hora).'
            : 'Ingresa una fecha y hora válida en hora de Rapa Nui.',
      };
    }
    const effectiveMs = Date.parse(iso);
    if (!Number.isFinite(effectiveMs) || effectiveMs > now.getTime()) {
      return { validationError: 'La hora de hospitalización no puede ser futura.' };
    }
    if (patient.admissionDate) {
      const admissionTime = /^\d{2}:\d{2}$/.test(patient.admissionTime || '')
        ? patient.admissionTime
        : '00:00';
      const admissionInstants = resolveClinicalWallClockInstants(
        `${patient.admissionDate}T${admissionTime}`
      );
      const admissionMs = admissionInstants[0] ? Date.parse(admissionInstants[0]) : NaN;
      if (Number.isFinite(admissionMs) && effectiveMs < admissionMs) {
        return {
          validationError:
            'La hospitalización en cama médico-quirúrgica no puede ser anterior al ingreso del RN.',
        };
      }
    }
    return { iso };
  };

  const handleConfirm = async () => {
    if (busy) return;
    setError(null);
    if (!effectiveBedId) {
      setError('Selecciona una cama de hospitalización disponible.');
      return;
    }
    const now = new Date();
    const { iso: effectiveAt, validationError } = resolveEffectiveAt(now);
    if (!effectiveAt || validationError) {
      setError(validationError ?? 'Hora inválida.');
      return;
    }

    const reviewedAt = formatClinicalInstantISO(now);
    const actorName = currentUser?.displayName || currentUser?.email || 'Equipo clínico';
    const actorId = currentUser?.uid || currentUser?.email || 'session';
    const record = readRecord?.();
    const mother = isNestedCrib ? record?.beds?.[sourceBedId] : undefined;

    const hospitalizedPatient = buildNeonatalHospitalizedPatient({
      patient,
      targetBedId: effectiveBedId,
      sourceBedId,
      censusDate,
      effectiveAt,
      reviewedAt,
      reviewedBy: actorName,
      actorId,
      ownerKey: buildRayenReviewOwnerKey({
        ...patient,
        bedId: effectiveBedId,
        bedMode: 'Cama',
        clinicalCrib: undefined,
      }),
      runId: record?.rayenSync?.runId,
      maternalName: mother?.patientName?.trim() || patient.neonatalPlacementDecision?.maternalName,
      parentEpisodeId:
        mother?.clinicalEpisodeId || patient.neonatalPlacementDecision?.parentEpisodeId,
      needsBedChangeReminder: true,
    });

    setBusy(true);
    try {
      if (isNestedCrib) {
        if (!patchRecord || !record) {
          setError('No fue posible acceder al registro del censo para trasladar la cuna.');
          return;
        }
        if (!isRegularBedFree(record.beds?.[effectiveBedId])) {
          setError('La cama seleccionada dejó de estar disponible. Elige otra cama libre.');
          return;
        }
        await patchRecord({
          [`beds.${effectiveBedId}`]: hospitalizedPatient,
          [`beds.${sourceBedId}.clinicalCrib`]: undefined,
        } as DailyRecordPatch);
      } else if (onSaveStandalone) {
        await onSaveStandalone({
          bedMode: hospitalizedPatient.bedMode,
          specialty: hospitalizedPatient.specialty,
          neonatalPlacementDecision: hospitalizedPatient.neonatalPlacementDecision,
          bedReview: hospitalizedPatient.bedReview,
        });
      }
      onClose();
    } catch {
      setError('No se pudo guardar el cambio de modalidad del RN. Intenta nuevamente.');
    } finally {
      setBusy(false);
    }
  };

  const formattedNow = readClinicalTimestamp(formatClinicalInstantISO());

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Hospitalizar RN en cama médico-quirúrgica"
      icon={<BedDouble size={16} />}
      size="md"
      headerIconColor="text-teal-700"
    >
      <div className="space-y-3.5 text-xs text-slate-700">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="font-semibold text-slate-800">{patient.patientName}</p>
          <p className="mt-0.5 text-[11px] text-slate-600">
            Origen: <span className="font-medium">C-{sourceBedId}</span>
            {patient.admissionDate ? ` · FI ${patient.admissionDate}` : ''}
            {patient.admissionTime ? ` ${patient.admissionTime}` : ''}
          </p>
        </div>

        <p className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
          <AlertTriangle size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-700" />
          <span>
            El RN pasará a modo <strong>Cama médico-quirúrgica</strong> (contará en ocupación y
            CUDYR desde la hora efectiva) y quedará un recordatorio visible para actualizar el tipo
            de cama/servicio en <strong>Gestión de Camas</strong>.
          </span>
        </p>

        {isNestedCrib && (
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-slate-700">
              Cama de hospitalización disponible (la madre permanece en {sourceBedId})
            </span>
            {freeBeds.length === 0 ? (
              <p role="alert" className="text-xs text-red-700">
                No hay camas de dotación libres en este momento. Libera una cama primero.
              </p>
            ) : (
              <select
                aria-label="Cama de hospitalización para el RN"
                value={effectiveBedId}
                onChange={event => {
                  setSelectedBedId(event.target.value);
                  setError(null);
                }}
                className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
              >
                {freeBeds.map(bed => (
                  <option key={bed.id} value={bed.id}>
                    {bed.name} ({bed.type})
                  </option>
                ))}
              </select>
            )}
          </label>
        )}

        <div className="space-y-2">
          <span className="flex items-center gap-1 text-[11px] font-medium text-slate-700">
            <Clock size={12} aria-hidden="true" />
            Inicio de hospitalización en cama MQ (hora Rapa Nui)
          </span>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setTimeMode('now');
                setError(null);
              }}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                timeMode === 'now'
                  ? 'border-teal-600 bg-teal-50 text-teal-900'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              Desde ahora{formattedNow ? ` (${formattedNow.hhmm})` : ''}
            </button>
            <button
              type="button"
              onClick={() => {
                setTimeMode('custom');
                setError(null);
              }}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                timeMode === 'custom'
                  ? 'border-teal-600 bg-teal-50 text-teal-900'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              Indicar hora anterior
            </button>
          </div>

          {timeMode === 'custom' && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                type="datetime-local"
                aria-label="Fecha y hora efectiva de hospitalización del RN"
                value={customLocalTime}
                onChange={event => {
                  setCustomLocalTime(event.target.value);
                  setSelectedDstIso('');
                  setError(null);
                }}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              />
              {customCandidates.length > 1 && (
                <select
                  aria-label="Ocurrencia horaria (cambio de hora)"
                  value={selectedDstIso}
                  onChange={event => setSelectedDstIso(event.target.value)}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800"
                >
                  <option value="">Selecciona ocurrencia…</option>
                  {customCandidates.map((iso, index) => (
                    <option key={iso} value={iso}>
                      {index === 0 ? 'Primera' : 'Segunda'} ocurrencia (UTC{iso.slice(-6)})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>

        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-2.5 py-1.5 text-xs text-red-700">
            {error}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className={buttonClassName('ghost', 'sm')}
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={busy || (isNestedCrib && freeBeds.length === 0)}
            className={buttonClassName('primary', 'sm')}
          >
            {busy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
            Confirmar hospitalización RN
          </button>
        </div>
      </div>
    </BaseModal>
  );
};
