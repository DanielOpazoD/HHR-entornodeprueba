import React, { Suspense, useRef, useState } from 'react';
import { FileText, Printer, ZoomIn, ZoomOut } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { resolveExamRequestPatientIdentity } from '../exam-request/examRequestPatientIdentity';
import type { ImagingRequestDialogProps } from './types';
import { useImagingLogic } from './useImagingLogic';
import { ImagingSidebar } from './ImagingSidebar';
import { ImagingViewer } from './ImagingViewer';

const UserSignatureDialog = lazyWithRetry(() => import('@/components/layout/UserSignatureDialog'));

export const ImagingRequestDialog: React.FC<ImagingRequestDialogProps> = props => {
  const sessionEpoch = useSessionEpoch();
  if (!props.isOpen) return null;
  const identity = resolveExamRequestPatientIdentity(props.patient);
  return <ImagingRequestDialogBody key={sessionEpoch + ':' + identity} {...props} />;
};

const ImagingRequestDialogBody: React.FC<ImagingRequestDialogProps> = ({
  isOpen,
  onClose,
  patient,
}) => {
  const form = useImagingLogic({ isOpen, patient });
  const { signing, signatureUid, isPrinting } = form;
  const [signatureDialogOpen, setSignatureDialogOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const heading = useRef<HTMLSpanElement>(null);
  const diagnosis = useRef<HTMLInputElement>(null);
  const physician = useRef<HTMLInputElement>(null);
  const editors = {
    diagnostico: {
      ref: diagnosis,
      label: 'Diagnóstico',
      onChange: form.setDiagnosis,
    },
    medicoTratante: {
      ref: physician,
      label: 'Médico solicitante',
      onChange: form.setRequestingPhysician,
    },
  };
  const printLabel = isPrinting ? 'Preparando…' : 'Imprimir';

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      dataTestId="imaging-request-modal"
      size="5xl"
      className="flex h-[calc(100dvh-2rem)] max-h-[1180px] flex-col [&>div:first-child]:shrink-0 [&>div:first-child]:py-1.5"
      bodyClassName="min-h-0 max-h-none flex flex-1 flex-col"
      title={
        <span ref={heading} tabIndex={-1} className="outline-none">
          Solicitud de imágenes
        </span>
      }
      icon={<FileText />}
      headerIconColor="text-teal-700"
      initialFocusRef={heading}
      headerActions={
        <>
          <button
            type="button"
            className="flex size-8 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 lg:hidden"
            onClick={() => setZoomed(value => !value)}
            aria-label={zoomed ? 'Ajustar al ancho' : 'Ampliar planilla'}
          >
            {zoomed ? <ZoomOut size={16} /> : <ZoomIn size={16} />}
          </button>
          <button
            type="button"
            aria-label={printLabel}
            onClick={form.handlePrint}
            disabled={isPrinting || signing.busy || signing.failed}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
          >
            <Printer size={14} aria-hidden="true" />
            <span className="hidden sm:inline">{printLabel}</span>
          </button>
        </>
      }
    >
      {form.printError && (
        <p role="alert" className="bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
          {form.printError}
        </p>
      )}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <ImagingSidebar
          selectedDoc={form.selectedDoc}
          setSelectedDoc={form.setSelectedDoc}
          onEdit={field => {
            const input = editors[field].ref.current;
            input?.focus({ preventScroll: true });
            input?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
          }}
          toolMode={form.toolMode}
          setToolMode={form.setToolMode}
          markCount={form.marks.length}
          handleUndoMark={form.handleUndoMark}
          signing={signing}
          onConfigureSignature={signatureUid ? () => setSignatureDialogOpen(true) : undefined}
          onResetSignaturePlacement={
            form.hasCustomSignaturePlacement ? form.resetSignaturePlacement : undefined
          }
        />
        <ImagingViewer
          key={form.selectedDoc}
          zoomed={zoomed}
          selectedDoc={form.selectedDoc}
          patient={form.formPatient}
          requestingPhysician={form.requestingPhysician}
          editors={editors}
          handleCanvasClick={form.handleCanvasClick}
          marks={form.marks}
          setMarks={form.setMarks}
          activeText={form.activeText}
          setActiveText={form.setActiveText}
          signatureUrl={signing.signature.url}
          stampUrl={signing.stamp.url}
          signatureBox={form.signatureBox}
          stampBox={form.stampBox}
          onSignatureBoxChange={form.updateSignatureBox}
          onStampBoxChange={form.updateStampBox}
        />
      </div>
      {signatureDialogOpen && signatureUid && (
        <Suspense fallback={null}>
          <UserSignatureDialog
            key={signatureUid}
            uid={signatureUid}
            onClose={() => setSignatureDialogOpen(false)}
          />
        </Suspense>
      )}
    </BaseModal>
  );
};
