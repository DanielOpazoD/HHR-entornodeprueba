/**
 * ExamRequestModal Component
 *
 * Laboratory request form with print. With the census patients as candidates, each patient added
 * gets its own tab and printed page; the census row, the census selection and the clinical
 * explorer all open it that way. Without candidates it serves the one patient given.
 *
 */

import React, { Suspense, useId, useMemo, useState } from 'react';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { Printer, FlaskConical, Move, PenLine, RotateCcw, Stamp, UserRound } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import {
  useExamRequestOrders,
  type ExamRequestCandidate,
} from '@/features/census/components/exam-request/useExamRequestOrders';
import { useCurrentSignatureUid } from '@/hooks/useUserSignatureImage';
import { useDocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';
import type { InlineSignatureTransform } from '@/utils/signaturePlacementUtils';

const UserSignatureDialog = lazyWithRetry(() => import('@/components/layout/UserSignatureDialog'));
import type { PatientData } from '@/types/domain/patient';
import { EXAM_REQUEST_PRINT_STYLES } from '@/features/census/components/exam-request/examRequestPrintStyles';
import { buildExamRequestModalShellModel } from '@/features/census/components/exam-request/examRequestModalController';
import { resolveExamRequestPatientIdentity } from '@/features/census/components/exam-request/examRequestPatientIdentity';
import { ExamRequestForm } from '@/features/census/components/exam-request/ExamRequestForm';
import {
  ExamRequestPatientTabs,
  examRequestPanelId,
  examRequestTabId,
} from '@/features/census/components/exam-request/ExamRequestPatientTabs';

interface ExamRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  patient: PatientData;
  recordDate?: string;
  /** Census patients that may join this request: a tab each, printed one page per patient. */
  candidates?: ExamRequestCandidate[];
  /** Key of `patient` among `candidates`. */
  patientKey?: string;
  /** Other candidates that open with their own tab, such as a selection in the census. */
  alsoInclude?: readonly string[];
}

const DEFAULT_LAB_SIGNATURE_TRANSFORM: InlineSignatureTransform = { x: 0, y: 0, height: 28 };
const DEFAULT_LAB_STAMP_TRANSFORM: InlineSignatureTransform = { x: 0, y: 0, height: 36 };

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
  const shellModel = buildExamRequestModalShellModel(requests.active?.patient ?? patient);
  const idPrefix = useId();
  const orderCount = requests.orders.length;
  const signatureUid = useCurrentSignatureUid();
  const signing = useDocumentSignatureSelection(signatureUid);
  const [signatureDialogOpen, setSignatureDialogOpen] = useState(false);
  const [signatureTransform, setSignatureTransform] = useState<InlineSignatureTransform>(
    DEFAULT_LAB_SIGNATURE_TRANSFORM
  );
  const [stampTransform, setStampTransform] = useState<InlineSignatureTransform>(
    DEFAULT_LAB_STAMP_TRANSFORM
  );
  const hasCustomTransform =
    signatureTransform.x !== DEFAULT_LAB_SIGNATURE_TRANSFORM.x ||
    signatureTransform.y !== DEFAULT_LAB_SIGNATURE_TRANSFORM.y ||
    signatureTransform.height !== DEFAULT_LAB_SIGNATURE_TRANSFORM.height ||
    stampTransform.x !== DEFAULT_LAB_STAMP_TRANSFORM.x ||
    stampTransform.y !== DEFAULT_LAB_STAMP_TRANSFORM.y ||
    stampTransform.height !== DEFAULT_LAB_STAMP_TRANSFORM.height;

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      printable={true}
      title={
        <span className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-emerald-700 text-white shadow-md shadow-emerald-500/20">
            <FlaskConical size={16} />
          </span>
          <span className="flex flex-col leading-tight">
            <span className="text-[15px] font-bold tracking-tight text-slate-800">
              {shellModel.title}
            </span>
            <span className="text-[11px] font-medium text-slate-400">{shellModel.subtitle}</span>
          </span>
        </span>
      }
      size="full"
      variant="white"
      dataModule="exam-request"
      dataTestId="exam-request-modal"
      className="!rounded-2xl ring-1 ring-black/[0.03]"
      bodyClassName="max-h-[90vh] overflow-y-auto px-5 py-4"
      headerActions={
        orderCount > 0 && (
          <button
            onClick={requests.print}
            disabled={signing.busy}
            title={
              signing.busy
                ? 'Esperando a que termine de cargar su firma o timbre'
                : orderCount > 1
                  ? `Imprime las ${orderCount} órdenes en un solo documento, una página por paciente`
                  : undefined
            }
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-b from-emerald-500 to-emerald-600 px-4 py-2 text-[13px] font-semibold text-white shadow-md shadow-emerald-600/25 transition-all hover:from-emerald-600 hover:to-emerald-700 hover:shadow-lg hover:shadow-emerald-600/30 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 print:hidden"
          >
            <Printer size={14} />
            {signing.busy
              ? 'Cargando firma…'
              : orderCount > 1
                ? `Imprimir ${orderCount} órdenes`
                : 'Imprimir'}
          </button>
        )
      }
    >
      {severalPatients && candidates && (
        <ExamRequestPatientTabs
          idPrefix={idPrefix}
          candidates={pool}
          orders={requests.orders}
          activeKey={requests.active?.key}
          isIncluded={requests.isIncluded}
          onSelect={requests.selectOrder}
          onTogglePatient={requests.togglePatient}
        />
      )}

      {orderCount === 0 && (
        <p role="status" className="mb-4 text-[12px] text-slate-600">
          Los pacientes de esta solicitud ya no están en el censo del día. Agregue otro o cierre la
          ventana.
        </p>
      )}

      {/* Patient info banner */}
      {orderCount > 0 && (
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-emerald-100 bg-gradient-to-r from-emerald-50/80 via-emerald-50/40 to-transparent px-4 py-3 print:hidden">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
            <UserRound size={16} />
          </div>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
            <span className="font-semibold text-slate-700">{shellModel.patientName}</span>
            {shellModel.patientRut && (
              <>
                <span className="text-slate-400">|</span>
                <span className="text-slate-500">{shellModel.patientRut}</span>
              </>
            )}
            {shellModel.patientPathology && (
              <>
                <span className="text-slate-400">|</span>
                <span
                  className="max-w-[260px] truncate text-slate-500"
                  title={shellModel.patientPathology}
                >
                  {shellModel.patientPathology}
                </span>
              </>
            )}
            {shellModel.patientBedName && (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-emerald-100/80 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                {shellModel.patientBedName}
              </span>
            )}
          </div>
        </div>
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

      {orderCount > 0 && signatureUid && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/80 px-3.5 py-2 text-[12px] print:hidden">
          <div className="flex flex-wrap items-center gap-4">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Firma y timbre
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700">
              <input
                type="checkbox"
                checked={signing.signature.include}
                onChange={event => signing.signature.setInclude(event.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              <PenLine size={13} className="text-slate-500" />
              <span className="font-medium">Firma</span>
              {signing.signature.saved.status === 'none' && !signing.signature.localUrl && (
                <span className="text-[11px] text-slate-400">(sin guardar)</span>
              )}
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700">
              <input
                type="checkbox"
                checked={signing.stamp.include}
                onChange={event => signing.stamp.setInclude(event.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              <Stamp size={13} className="text-slate-500" />
              <span className="font-medium">Timbre</span>
              {signing.stamp.saved.status === 'none' && !signing.stamp.localUrl && (
                <span className="text-[11px] text-slate-400">(sin guardar)</span>
              )}
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {signing.hasAnyAsset && (
              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                <Move size={11} className="text-emerald-600" />
                Arrastra y redimensiona en la hoja
              </span>
            )}
            {hasCustomTransform && (
              <button
                type="button"
                onClick={() => {
                  setSignatureTransform(DEFAULT_LAB_SIGNATURE_TRANSFORM);
                  setStampTransform(DEFAULT_LAB_STAMP_TRANSFORM);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 shadow-sm transition-colors hover:border-emerald-300 hover:text-emerald-700"
              >
                <RotateCcw size={11} />
                Restablecer posición
              </button>
            )}
            <button
              type="button"
              onClick={() => setSignatureDialogOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 shadow-sm transition-colors hover:border-emerald-300 hover:text-emerald-700"
            >
              <PenLine size={12} />
              Configurar firma y timbre
            </button>
          </div>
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

      {/* Only the active order shows; printing takes every order, one page each. */}
      <div className="flex flex-col gap-4">
        {requests.orders.map((order, index) => (
          <ExamRequestForm
            key={order.key}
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
            className={order.key === requests.active?.key ? undefined : 'hidden print:block'}
            style={index < orderCount - 1 ? { breakAfter: 'page' } : undefined}
            signatureUrl={signing.signature.url}
            stampUrl={signing.stamp.url}
            signatureTransform={signatureTransform}
            stampTransform={stampTransform}
            onSignatureTransformChange={setSignatureTransform}
            onStampTransformChange={setStampTransform}
            panel={
              severalPatients
                ? {
                    id: examRequestPanelId(idPrefix, index),
                    labelledBy: examRequestTabId(idPrefix, index),
                  }
                : undefined
            }
          />
        ))}
      </div>

      <style dangerouslySetInnerHTML={{ __html: EXAM_REQUEST_PRINT_STYLES }} />
    </BaseModal>
  );
};
