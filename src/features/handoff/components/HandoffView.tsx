import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import React, { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { MessageSquare } from 'lucide-react';
import './nursingHandoff.css';
import { HandoffChecklistSection } from './HandoffChecklistSection';
import { HandoffCudyrPrint } from './HandoffCudyrPrint';
import { HandoffPrintHeader } from './HandoffPrintHeader';
import { HandoffNursingContent } from './HandoffNursingContent';
import { CensusLoadingState } from '@/components/ui/CensusLoadingState';
import { OperationalSyncBanner } from '@/components/ui/OperationalSyncBanner';
import { useDailyRecordBootstrapPhase, useDailyRecordStatus } from '@/context/DailyRecordContext';
import { useSyncQueueAlertCounts } from '@/hooks/useSyncQueueAlertCounts';
import { useUIState, UseUIStateReturn } from '@/hooks/useAppState';
import { shouldShowNightCudyrActions } from '@/features/handoff/controllers/handoffViewController';
import { useHandoffViewScreenModel } from '@/features/handoff/hooks/useHandoffViewScreenModel';

/**
 * Mounted only when `record` is null so subscribing to bootstrap phase never
 * re-renders the active handoff table on routine saves or sync ticks.
 */
const HandoffNoRecordState: React.FC = () => {
  const bootstrapPhase = useDailyRecordBootstrapPhase();

  if (bootstrapPhase === 'confirmed_empty') {
    return (
      <div className="mx-auto mt-8 max-w-lg rounded-lg border border-slate-200 bg-white p-6 text-center font-sans text-slate-600">
        <p className="font-medium text-slate-700">Este día no tiene censo.</p>
        <p className="mt-1.5 text-sm text-slate-500">
          La entrega de turno aparece cuando existe el censo del día.
        </p>
      </div>
    );
  }

  if (bootstrapPhase === 'remote_record_timeout') {
    return (
      <div
        className="mx-auto mt-8 max-w-lg rounded-lg border border-amber-200 bg-amber-50 p-5 text-center font-sans text-slate-800"
        role="alert"
      >
        <p className="font-medium">No se pudo leer la entrega de turno de este día.</p>
        <p className="mt-2 text-sm text-slate-700">
          Revisa tu conexión. Se volverá a intentar al recuperarla o al volver a esta ventana.
        </p>
      </div>
    );
  }

  return <CensusLoadingState />;
};

/**
 * Mounts print-only DOM (such as the night CUDYR annex) strictly while printing
 * or under print media emulation so routine typing in HandoffView does not
 * render hidden print tables on every keystroke.
 */
const useIsPrinting = (): boolean => {
  const [isPrinting, setIsPrinting] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('print').matches
      : false
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleBeforePrint = () => {
      flushSync(() => setIsPrinting(true));
    };
    const handleAfterPrint = () => setIsPrinting(false);
    window.addEventListener('beforeprint', handleBeforePrint);
    window.addEventListener('afterprint', handleAfterPrint);

    const mediaQuery = typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
    const handleMediaChange = (event: MediaQueryListEvent) => {
      setIsPrinting(event.matches);
    };
    mediaQuery?.addEventListener?.('change', handleMediaChange);

    return () => {
      window.removeEventListener('beforeprint', handleBeforePrint);
      window.removeEventListener('afterprint', handleAfterPrint);
      mediaQuery?.removeEventListener?.('change', handleMediaChange);
    };
  }, []);

  return isPrinting;
};

const NightCudyrPrintGate: React.FC = () => {
  const isPrinting = useIsPrinting();
  if (!isPrinting) return null;
  return (
    <div className="print:break-before-page">
      <HandoffCudyrPrint />
    </div>
  );
};

const HandoffSyncBannerSlot: React.FC = () => {
  const { syncStatus } = useDailyRecordStatus();
  const { failed, conflict } = useSyncQueueAlertCounts();

  if (syncStatus === 'error') {
    return (
      <OperationalSyncBanner
        visible
        label="Error de sincronización"
        message="La entrega local sigue visible, pero la última sincronización reportó un error. Reintenta o recarga antes de cerrar el turno."
        severity="error"
        phase="error"
        showLocalQueueAction
        testId="handoff-operational-state-banner"
      />
    );
  }

  const totalQuarantined = failed + conflict;
  if (totalQuarantined === 0) return null;

  const parts = [
    failed > 0 ? `${failed} ${failed === 1 ? 'cambio fallido' : 'cambios fallidos'}` : '',
    conflict > 0 ? `${conflict} ${conflict === 1 ? 'conflicto' : 'conflictos'}` : '',
  ].filter(Boolean);

  return (
    <OperationalSyncBanner
      visible
      label="Cambios pendientes sin sincronizar"
      message={`Hay ${parts.join(' y ')} en este equipo. Revisa la cola local o recarga antes de dar el turno por cerrado.`}
      severity={failed > 0 ? 'error' : 'warning'}
      phase="error"
      showLocalQueueAction
      testId="handoff-operational-state-banner"
    />
  );
};

interface HandoffViewProps {
  readOnly?: boolean;
  ui?: UseUIStateReturn;
}

interface HandoffViewContentProps extends Omit<HandoffViewProps, 'ui'> {
  ui: UseUIStateReturn;
}

const HandoffViewContent: React.FC<HandoffViewContentProps> = ({
  readOnly = false,
  ui: handoffUi,
}) => {
  const {
    record,
    title,
    readOnly: effectiveReadOnly,
    nursesList,
    schedule,
    noteField,
    deliversList,
    receivesList,
    tensList,
    hasAnyPatients,
    visibleBeds,
    selectedShift,
    setSelectedShift,
    clinicalEventActions,
    shouldShowPatient,
    handleNursingNoteChange,
    updateHandoffChecklist,
    updateHandoffNovedades,
    updateHandoffReceives,
    tableHeaderClass,
  } = useHandoffViewScreenModel({ readOnly, ui: handoffUi });
  if (!record) {
    return <HandoffNoRecordState />;
  }

  return (
    <div className="nursing-handoff space-y-2.5 print:space-y-2 pb-20 font-sans w-full max-w-[1320px] mx-auto print:max-w-none print:pb-0">
      <HandoffPrintHeader
        title={title}
        dateString={record.date ? formatDateDDMMYYYY(record.date) : ''}
        Icon={MessageSquare}
        schedule={schedule}
        selectedShift={selectedShift}
        deliversList={deliversList}
        receivesList={receivesList}
        tensList={tensList}
      />
      <HandoffSyncBannerSlot />
      {/* No on-screen header: the title is already in the navbar tab, and the shift switcher
          lives in the checklist section. */}
      <HandoffChecklistSection
        selectedShift={selectedShift}
        setSelectedShift={setSelectedShift}
        record={record}
        deliversList={deliversList}
        receivesList={receivesList}
        nursesList={nursesList}
        readOnly={effectiveReadOnly}
        onUpdateReceives={updateHandoffReceives}
        onUpdateChecklist={updateHandoffChecklist}
      />
      <HandoffNursingContent
        visibleBeds={visibleBeds}
        record={record}
        noteField={noteField}
        onNoteChange={handleNursingNoteChange}
        tableHeaderClass={tableHeaderClass}
        readOnly={effectiveReadOnly}
        hasAnyPatients={hasAnyPatients}
        shouldShowPatient={shouldShowPatient}
        clinicalEventActions={clinicalEventActions}
        selectedShift={selectedShift}
        updateHandoffNovedades={updateHandoffNovedades}
      />
      {shouldShowNightCudyrActions(selectedShift) && <NightCudyrPrintGate />}
    </div>
  );
};

const HandoffViewWithLocalUi: React.FC<Omit<HandoffViewProps, 'ui'>> = props => {
  const localUi = useUIState();
  return <HandoffViewContent {...props} ui={localUi} />;
};

export const HandoffView: React.FC<HandoffViewProps> = props => {
  if (props.ui) {
    return <HandoffViewContent {...props} ui={props.ui} />;
  }

  return <HandoffViewWithLocalUi {...props} />;
};
