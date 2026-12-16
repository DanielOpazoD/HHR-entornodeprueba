import React from 'react';
import { Clock3, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { Time24Input } from '@/components/ui/Time24Input';
import { createScopedLogger } from '@/services/utils/loggerScope';
import { getShiftSchedule } from '@/utils/clinicalDayUtils';
import type {
  DailyRecordStaffingDetailsV1,
  DetailedStaffAssignment,
  DetailedStaffingRole,
  DetailedStaffingShift,
} from '@/types/domain/dailyRecordStaffingDetails';
import {
  addDetailedStaffingExtra,
  removeDetailedStaffingExtra,
  resetDetailedStaffingAssignmentToStandard,
  updateDetailedStaffingAssignment,
} from '@/services/staff/dailyRecordDetailedStaffing';
import type { EloisaStaffIdentity } from '@/services/staff/eloisaStaffIdentity';
import {
  buildResolvedStaffSelectionOptions,
  isVacancySelection,
  resolveStaffSelectionValue,
} from '@/services/staff/staffSelectionPresentation';
import { StaffSelectionNameHint } from './StaffSelectionNameHint';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { useStaffContext } from '@/context/StaffContext';

const staffShiftDetailsLogger = createScopedLogger('StaffShiftDetailsModal');
const NO_IDENTITIES: EloisaStaffIdentity[] = [];

interface StaffShiftDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  role: DetailedStaffingRole;
  initialShift?: DetailedStaffingShift;
  recordDate: string;
  detail: DailyRecordStaffingDetailsV1;
  nursesList: string[];
  tensList: string[];
  onSave: (detail: DailyRecordStaffingDetailsV1) => Promise<void> | void;
}

const SHIFT_LABELS: Record<DetailedStaffingShift, string> = {
  day: 'Turno Largo',
  night: 'Turno Noche',
};

const ROLE_LABELS: Record<DetailedStaffingRole, string> = {
  nurse: 'Enfermería',
  tens: 'TENS',
};

const resolveAssignmentLabel = (assignment: DetailedStaffAssignment, extraIndex: number) => {
  if (assignment.slotType === 'standard') {
    return `Base ${(assignment.standardSlotIndex ?? 0) + 1}`;
  }

  return `Refuerzo ${extraIndex}`;
};

const StaffRoleSection: React.FC<{
  draft: DailyRecordStaffingDetailsV1;
  shift: DetailedStaffingShift;
  role: DetailedStaffingRole;
  recordDate: string;
  catalog: string[];
  onChange: (detail: DailyRecordStaffingDetailsV1) => void;
}> = ({ draft, shift, role, recordDate, catalog, onChange }) => {
  const assignments = draft[shift][role === 'nurse' ? 'nurses' : 'tens'];
  // The same people and presentation as the header selector: one option per person.
  const { staffIdentities = NO_IDENTITIES } = useStaffContext();
  const options = React.useMemo(
    () =>
      buildResolvedStaffSelectionOptions(
        catalog,
        assignments.map(assignment => assignment.name),
        staffIdentities,
        role
      ),
    [assignments, catalog, staffIdentities, role]
  );
  let extraIndex = 0;

  return (
    <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-sm font-semibold text-slate-800">{ROLE_LABELS[role]}</h4>
          <p className="text-xs text-slate-500">
            Configura horarios individuales y agrega refuerzos si hace falta.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onChange(addDetailedStaffingExtra(draft, recordDate, shift, role))}
          className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-3 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-slate-300 hover:text-slate-900"
        >
          <Plus size={14} />
          Agregar
        </button>
      </div>

      <div className="space-y-2">
        {assignments.map(assignment => {
          const currentExtraIndex = assignment.slotType === 'extra' ? ++extraIndex : extraIndex;
          const selected = resolveStaffSelectionValue(
            assignment.name,
            staffIdentities,
            role,
            options
          );
          const hintId = `staff-detail-${assignment.id}-name`;

          return (
            <div
              key={assignment.id}
              className="grid grid-cols-1 gap-2 rounded-xl border border-slate-100 bg-slate-50/90 p-3 md:grid-cols-[88px_minmax(0,1fr)_110px_110px_auto]"
            >
              <div className="flex items-center text-xs font-semibold uppercase tracking-wide text-slate-500">
                {resolveAssignmentLabel(assignment, currentExtraIndex)}
              </div>
              {/* As in the header selector: the saved name stays readable on hover or focus. */}
              <div className="group relative">
                <select
                  value={selected}
                  aria-describedby={isVacancySelection(assignment.name) ? undefined : hintId}
                  onChange={event =>
                    onChange(
                      updateDetailedStaffingAssignment(draft, shift, role, assignment.id, {
                        name: event.target.value,
                      })
                    )
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-medical-400 focus:outline-none"
                >
                  {options.map(option => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
                <StaffSelectionNameHint id={hintId} name={selected} />
              </div>
              <Time24Input
                aria-label={`Hora de inicio ${resolveAssignmentLabel(assignment, currentExtraIndex)}`}
                value={assignment.startTime}
                onValueChange={startTime =>
                  onChange(
                    updateDetailedStaffingAssignment(draft, shift, role, assignment.id, {
                      startTime,
                    })
                  )
                }
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm tabular-nums text-slate-700 focus:border-medical-400 focus:outline-none"
              />
              <Time24Input
                aria-label={`Hora de término ${resolveAssignmentLabel(assignment, currentExtraIndex)}`}
                value={assignment.endTime}
                onValueChange={endTime =>
                  onChange(
                    updateDetailedStaffingAssignment(draft, shift, role, assignment.id, {
                      endTime,
                    })
                  )
                }
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm tabular-nums text-slate-700 focus:border-medical-400 focus:outline-none"
              />
              <div className="flex items-center justify-end gap-1">
                <button
                  type="button"
                  onClick={() =>
                    onChange(
                      resetDetailedStaffingAssignmentToStandard(
                        draft,
                        recordDate,
                        shift,
                        role,
                        assignment.id
                      )
                    )
                  }
                  className="rounded-full p-2 text-slate-400 transition-colors hover:bg-white hover:text-slate-700"
                  aria-label={`Restablecer horario estándar de ${ROLE_LABELS[role]}`}
                >
                  <RotateCcw size={14} />
                </button>
                {assignment.slotType === 'extra' && (
                  <button
                    type="button"
                    onClick={() =>
                      onChange(removeDetailedStaffingExtra(draft, shift, role, assignment.id))
                    }
                    className="rounded-full p-2 text-rose-400 transition-colors hover:bg-white hover:text-rose-600"
                    aria-label={`Eliminar refuerzo de ${ROLE_LABELS[role]}`}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export const StaffShiftDetailsModal: React.FC<StaffShiftDetailsModalProps> = ({
  isOpen,
  onClose,
  role,
  initialShift = 'day',
  recordDate,
  detail,
  nursesList,
  tensList,
  onSave,
}) => {
  const [draft, setDraft] = React.useState(detail);
  const [isSaving, setIsSaving] = React.useState(false);
  const [activeShift, setActiveShift] = React.useState<DetailedStaffingShift>(initialShift);
  const schedule = React.useMemo(() => getShiftSchedule(recordDate), [recordDate]);
  const scheduleText =
    activeShift === 'day'
      ? `${schedule.dayStart} - ${schedule.dayEnd}`
      : `${schedule.nightStart} - ${schedule.nightEnd}`;
  const roleLabel = ROLE_LABELS[role];
  const activeCatalog = role === 'nurse' ? nursesList : tensList;

  if (useChangedOnRender([detail, initialShift, isOpen], 'updatesOnly') && isOpen) {
    setDraft(detail);
    setIsSaving(false);
    setActiveShift(initialShift);
  }

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSave(draft);
      onClose();
    } catch (error) {
      // The save already told the user. The modal stays open, ready to retry.
      staffShiftDetailsLogger.warn('Staffing details save failed', error);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={`Configuración detallada ${roleLabel}`}
      icon={<Clock3 size={18} />}
      size="3xl"
      variant="white"
      bodyClassName="space-y-4 bg-slate-50 p-4"
    >
      <section className="rounded-2xl border border-slate-200 bg-white p-2">
        <div
          className="inline-flex rounded-full bg-slate-100 p-1"
          role="tablist"
          aria-label={`Seleccionar turno de ${roleLabel}`}
        >
          {(['day', 'night'] as DetailedStaffingShift[]).map(shiftOption => {
            const isActive = activeShift === shiftOption;
            return (
              <button
                key={shiftOption}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveShift(shiftOption)}
                className={`rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-white text-slate-800 shadow-sm'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                {SHIFT_LABELS[shiftOption]}
              </button>
            );
          })}
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <p className="text-sm font-semibold text-slate-800">Horario estándar</p>
        <p className="mt-1 text-sm text-slate-600">
          {SHIFT_LABELS[activeShift]}: {scheduleText}
        </p>
        <p className="mt-1 text-xs text-slate-500">{schedule.description}</p>
      </section>

      <StaffRoleSection
        draft={draft}
        shift={activeShift}
        role={role}
        recordDate={recordDate}
        catalog={activeCatalog}
        onChange={setDraft}
      />

      <div className="flex justify-end gap-2 px-1">
        <button
          type="button"
          onClick={onClose}
          className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-600 transition-colors hover:border-slate-300 hover:text-slate-900"
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={isSaving}
          className="rounded-full bg-teal-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSaving ? 'Guardando…' : 'Guardar cambios'}
        </button>
      </div>
    </BaseModal>
  );
};
