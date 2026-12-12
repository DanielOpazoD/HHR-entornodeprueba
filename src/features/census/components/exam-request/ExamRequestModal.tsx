/**
 * ExamRequestModal Component
 *
 * Laboratory request form with print. With the census patients as candidates, each patient added
 * gets its own tab and copy count; the census row, the census selection and the clinical
 * explorer all open it that way. Without candidates it serves the one patient given.
 *
 */

import React, { Suspense, useId, useMemo, useState } from 'react';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { Printer, FlaskConical } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import {
  useExamRequestOrders,
  type ExamRequestCandidate,
} from '@/features/census/components/exam-request/useExamRequestOrders';
import { useCurrentSignatureUid } from '@/hooks/useUserSignatureImage';
import { useDocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';

const UserSignatureDialog = lazyWithRetry(() => import('@/components/layout/UserSignatureDialog'));
import type { PatientData } from '@/types/domain/patient';
import { EXAM_REQUEST_PRINT_STYLES } from '@/features/census/components/exam-request/examRequestPrintStyles';
import { ExamPatientSummary } from './ExamPatientInfo';
import { ExamSigningControls, INITIAL_PLACEMENT } from './ExamSigningControls';
import examStyles from './examRequest.css?inline';
import { resolveExamRequestPatientIdentity } from '@/features/census/components/exam-request/examRequestPatientIdentity';
import { ExamRequestForm } from '@/features/census/components/exam-request/ExamRequestForm';
import {
  ExamRequestPatientTabs,
  examRequestPanelId,
  examRequestTabId,
} from '@/features/census/components/exam-request/ExamRequestPatientTabs';

export interface ExamRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  patient: PatientData;
  recordDate?: string;
  /** Census patients that may join this request: a tab each, with copies grouped by patient. */
  candidates?: ExamRequestCandidate[];
  /** Key of `patient` among `candidates`. */
  patientKey?: string;
  /** Other candidates that open with their own tab, such as a selection in the census. */
  alsoInclude?: readonly string[];
}

const SINGLE_PATIENT_KEY = 'patient';

const hasSeveralPatients = ({ candidates, patientKey }: ExamRequestModalProps): boolean =>
  Boolean(patientKey && candidates?.some(candidate => candidate.key === patientKey));

/**
 * Mounted only while open, so every opening starts with nothing marked, and a session change
 * starts it over: several people share one computer. Whether it serves several patients is decided
 * when it opens, so the batch stays whole until it closes, whoever leaves the census; only that
 * patient's tab goes. With one patient the request restarts when another patient or episode takes
 * the bed.
 */
export const ExamRequestModal: React.FC<ExamRequestModalProps> = props => {
  const sessionEpoch = useSessionEpoch();
  const [batch, setBatch] = useState<{ severalPatients: boolean } | null>(null);
  if (!props.isOpen) {
    if (batch) setBatch(null);
    return null;
  }
  const severalPatients = batch ? batch.severalPatients : hasSeveralPatients(props);
  if (!batch) setBatch({ severalPatients });
  return (
    <ExamRequestDialog
      key={
        severalPatients
          ? `${sessionEpoch}:several`
          : `${sessionEpoch}:${resolveExamRequestPatientIdentity(props.patient)}`
      }
      {...props}
      severalPatients={severalPatients}
    />
  );
};

const ExamRequestDialog: React.FC<ExamRequestModalProps & { severalPatients: boolean }> = props => {
  const {
    isOpen,
    onClose,
    patient,
    recordDate,
    candidates,
    patientKey,
    alsoInclude,
    severalPatients,
  } = props;
  const pool = useMemo<ExamRequestCandidate[]>(
    () =>
      severalPatients && candidates
        ? // The opener's tab always shows the patient it was opened for.
          candidates.map(candidate =>
            candidate.key === patientKey ? { ...candidate, patient } : candidate
          )
        : [{ key: SINGLE_PATIENT_KEY, label: '', patient }],
    [severalPatients, candidates, patient, patientKey]
  );
  const requests = useExamRequestOrders({
    candidates: pool,
    initialKey: severalPatients && patientKey ? patientKey : SINGLE_PATIENT_KEY,
    alsoInclude: severalPatients
      ? alsoInclude?.filter(key => candidates?.some(candidate => candidate.key === key))
      : undefined,
  });
  const headingRef = React.useRef<HTMLSpanElement>(null);
  const idPrefix = useId();
  const orderCount = requests.orders.length;
  const signatureUid = useCurrentSignatureUid();
  const signing = useDocumentSignatureSelection(signatureUid);
  const [signatureDialogOpen, setSignatureDialogOpen] = useState(false);
  const [placement, setPlacement] = useState(INITIAL_PLACEMENT);
  const active = requests.active;
  const hasPatientTabs = severalPatients && !!candidates;
  // Prepare every sheet before the browser paginates, including for native print shortcuts.
  const pages = requests.orders.flatMap((order, orderIndex) =>
    Array.from({ length: order.copies }, (_, copy) => ({
      order,
      orderIndex,
      copy,
    }))
  );
  const totalCopies = pages.length;
  let printLabel = 'Imprimir';
  if (signing.busy) printLabel = 'Cargando firma…';
  else if (totalCopies > orderCount) printLabel = `Imprimir ${totalCopies} copias`;
  else if (orderCount > 1) printLabel = `Imprimir ${orderCount} órdenes`;

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      printable
      initialFocusRef={headingRef}
      title={
        <span ref={headingRef} tabIndex={-1} className="outline-none">
          Solicitud de Laboratorio
        </span>
      }
      icon={<FlaskConical />}
      headerIconColor="text-teal-700"
      size="full"
      dataModule="exam-request"
      dataTestId="exam-request-modal"
      bodyClassName="lab-body min-h-0 max-h-none overscroll-contain"
      headerActions={
        active && (
          <>
            {orderCount === 1 && (
              <span
                className="hidden text-xs font-medium tabular-nums text-slate-600 sm:inline"
                aria-live="polite"
              >
                {active.selectedExams.size === 1
                  ? '1 examen'
                  : `${active.selectedExams.size} exámenes`}
              </span>
            )}
            <button
              type="button"
              onClick={requests.print}
              disabled={signing.busy}
              aria-label={printLabel}
              title={
                signing.busy ? 'Esperando a que termine de cargar su firma o timbre' : printLabel
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 disabled:cursor-wait disabled:opacity-50"
            >
              <Printer size={14} aria-hidden="true" />
              <span className="hidden sm:inline">{printLabel}</span>
            </button>
          </>
        )
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        {hasPatientTabs && (
          <ExamRequestPatientTabs
            idPrefix={idPrefix}
            candidates={pool}
            orders={requests.orders}
            activeKey={active?.key}
            isIncluded={requests.isIncluded}
            onSelect={requests.selectOrder}
            onTogglePatient={requests.togglePatient}
          />
        )}
        {active && (
          <ExamPatientSummary
            patient={active.patient}
            copies={active.copies}
            onChangeCopies={requests.changeCopies}
            showName={!hasPatientTabs}
            recordDate={recordDate}
          />
        )}
      </div>
      {orderCount === 0 && (
        <p role="status" className="mb-4 text-[12px] text-slate-600">
          Los pacientes de esta solicitud ya no están en el censo del día. Agregue otro o cierre la
          ventana.
        </p>
      )}

      {(signing.signature.failed || signing.stamp.failed) && (
        <div
          role="status"
          className="mb-3 flex flex-wrap items-center gap-2 text-[12px] text-amber-700 print:hidden"
        >
          <span>
            {signing.signature.failed && signing.stamp.failed
              ? 'No se pudo cargar su firma ni su timbre. La línea FIRMA se imprimirá en blanco.'
              : signing.signature.failed
                ? 'No se pudo cargar su firma. La línea FIRMA se imprimirá sin firma.'
                : 'No se pudo cargar su timbre. La línea FIRMA se imprimirá sin timbre.'}
          </span>
          <button
            type="button"
            onClick={() => {
              if (signing.signature.failed) signing.signature.retry();
              if (signing.stamp.failed) signing.stamp.retry();
            }}
            className="rounded-md border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-50"
          >
            Reintentar
          </button>
        </div>
      )}

      {signatureDialogOpen && signatureUid && (
        <Suspense fallback={null}>
          <UserSignatureDialog
            key={signatureUid}
            uid={signatureUid}
            onClose={() => setSignatureDialogOpen(false)}
          />
        </Suspense>
      )}

      {/* Only the original has a tab, editable controls and a stable identity on screen. */}
      {pages.map(({ order, orderIndex, copy }, index) => (
        <ExamRequestForm
          key={`${order.key}:${copy}`}
          patient={order.patient}
          recordDate={recordDate}
          selectedExams={order.selectedExams}
          procedencia={order.procedencia}
          prevision={order.prevision}
          freeText={order.freeText}
          onToggleExam={requests.toggleExam}
          onProcedenciaChange={requests.setProcedencia}
          onPrevisionChange={requests.setPrevision}
          onFreeTextChange={requests.setFreeText}
          printOnly={copy > 0}
          active={copy === 0 && order.key === active?.key}
          style={index < pages.length - 1 ? { breakAfter: 'page' } : undefined}
          signatureUrl={signing.signature.url}
          stampUrl={signing.stamp.url}
          placement={placement}
          onPlacementChange={(kind, value) =>
            setPlacement(current => ({ ...current, [kind]: value }))
          }
          signingControls={
            signatureUid &&
            copy === 0 &&
            order.key === active?.key && (
              <ExamSigningControls
                signing={signing}
                placement={placement}
                onReset={kind =>
                  setPlacement(current => ({ ...current, [kind]: INITIAL_PLACEMENT[kind] }))
                }
                onConfigure={() => setSignatureDialogOpen(true)}
              />
            )
          }
          panel={
            severalPatients && copy === 0
              ? {
                  id: examRequestPanelId(idPrefix, orderIndex),
                  labelledBy: examRequestTabId(idPrefix, orderIndex),
                }
              : undefined
          }
        />
      ))}

      <style>{examStyles + EXAM_REQUEST_PRINT_STYLES}</style>
    </BaseModal>
  );
};
