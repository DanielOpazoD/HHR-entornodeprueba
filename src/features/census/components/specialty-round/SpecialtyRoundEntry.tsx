import { Suspense, useMemo, useState } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { ListChecks, Sparkles, Settings2 } from 'lucide-react';
import { useDailyRecordBeds } from '@/context/DailyRecordContext';
import { useAuth } from '@/context/AuthContext';
import { useDailyRecordFreshnessUi } from '@/features/census/hooks/useDailyRecordFreshnessUi';
import { hasPendingSpecialty } from './specialtyRoundModel';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { canPublishSpecialtyDecision } from '@/shared/access/operationalAccessPolicy';

const SpecialtyRoundWindow = lazyWithRetry(() =>
  import('./SpecialtyRoundWindow').then(module => ({
    default: module.SpecialtyRoundWindow,
  }))
);
const SpecialtyRulesWindow = lazyWithRetry(() =>
  import('./SpecialtyRulesWindow').then(module => ({
    default: module.SpecialtyRulesWindow,
  }))
);

export const SpecialtyRoundEntry = ({
  date,
  disabled,
  onWindowChange,
}: {
  date: string;
  disabled: boolean;
  onWindowChange?: (open: boolean) => void;
}) => {
  const [panel, setPanel] = useState<'round' | 'rules'>();
  const close = () => {
    setPanel(undefined);
    onWindowChange?.(false);
  };
  const show = (button: HTMLButtonElement, next: 'round' | 'rules') => {
    button.closest('details')?.removeAttribute('open');
    setPanel(next);
    onWindowChange?.(true);
  };
  const [menuOpen, setMenuOpen] = useState(false);
  const { role } = useAuth();
  const isAdmin = canPublishSpecialtyDecision(role);
  const beds = useDailyRecordBeds();
  const freshnessUi = useDailyRecordFreshnessUi(date);
  const pending = useMemo(() => hasPendingSpecialty(beds), [beds]);
  const roundDisabled =
    disabled || freshnessUi.isClinicalEditingBlocked || date !== getClinicalCalendarDateISO();
  return (
    <>
      <details
        className="relative print:hidden"
        data-testid="specialty-actions"
        data-overlay-open={menuOpen ? '' : undefined}
        onToggle={event => setMenuOpen(event.currentTarget.open)}
      >
        <summary
          className="inline-flex min-h-7 min-w-7 cursor-pointer list-none items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 [&::-webkit-details-marker]:hidden"
          aria-label="Opciones de especialidades del censo"
          title="Opciones de especialidades del censo"
        >
          <Settings2 size={14} aria-hidden="true" />
        </summary>
        <div className="absolute right-0 z-50 mt-1 min-w-56 rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
          {isAdmin && (
            <button
              type="button"
              disabled={disabled || freshnessUi.isClinicalEditingBlocked}
              onClick={event => show(event.currentTarget, 'rules')}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ListChecks size={14} aria-hidden="true" /> Reglas automáticas
            </button>
          )}
          <button
            type="button"
            onClick={event => show(event.currentTarget, 'round')}
            disabled={roundDisabled || !pending}
            title={
              !pending
                ? 'No hay pacientes pendientes de especialidad'
                : roundDisabled && !disabled
                  ? 'Disponible sólo para el día clínico vigente'
                  : undefined
            }
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles size={14} aria-hidden="true" /> Asignar especialidades
          </button>
        </div>
      </details>
      {panel === 'round' && (
        <Suspense fallback={null}>
          <SpecialtyRoundWindow key={date} date={date} disabled={roundDisabled} onClose={close} />
        </Suspense>
      )}
      {panel === 'rules' && (
        <Suspense fallback={null}>
          <SpecialtyRulesWindow
            date={date}
            disabled={disabled || freshnessUi.isClinicalEditingBlocked || !isAdmin}
            onClose={close}
          />
        </Suspense>
      )}
    </>
  );
};
