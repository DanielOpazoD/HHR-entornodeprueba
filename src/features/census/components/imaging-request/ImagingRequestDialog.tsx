import React, { Suspense, useState } from 'react';
import { FileText, Printer, UserRound } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { ImagingRequestDialogProps } from './types';

const UserSignatureDialog = lazyWithRetry(() => import('@/components/layout/UserSignatureDialog'));
import { useImagingLogic } from './useImagingLogic';
import { ImagingSidebar } from './ImagingSidebar';
import { ImagingViewer } from './ImagingViewer';
import {
  buildImagingDialogShellModel,
  IMAGING_DOCUMENT_OPTIONS,
} from './imagingRequestDialogController';

export const ImagingRequestDialog: React.FC<ImagingRequestDialogProps> = props => {
  const sessionEpoch = useSessionEpoch();
  if (!props.isOpen) return null;
  return <ImagingRequestDialogBody key={sessionEpoch} {...props} />;
};

const ImagingRequestDialogBody: React.FC<ImagingRequestDialogProps> = ({
  isOpen,
  onClose,
  patient,
}) => {
  const {
    selectedDoc,
    setSelectedDoc,
    requestingPhysician,
    setRequestingPhysician,
    debouncedPhysician,
    marks,
    setMarks,
    isPrinting,
    toolMode,
    setToolMode,
    activeText,
    setActiveText,
    handlePrint,
    handleCanvasClick,
    handleUndoMark,
    signatureUid,
    signing,
    printError,
    signatureBox,
    stampBox,
    updateSignatureBox,
    updateStampBox,
    hasCustomSignaturePlacement,
    resetSignaturePlacement,
  } = useImagingLogic({ isOpen, patient });
  const [signatureDialogOpen, setSignatureDialogOpen] = useState(false);
  const shellModel = buildImagingDialogShellModel(patient);

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      printable={false}
      variant="white"
      bodyClassName="max-h-[92vh] overflow-y-auto px-4 py-3"
      title={
        <span className="flex items-center gap-2.5">
          <span className="flex size-7 items-center justify-center rounded-md bg-teal-50 text-teal-700">
            <FileText size={15} />
          </span>
          <span className="flex flex-col leading-tight">
            <span className="text-sm font-semibold text-slate-800">{shellModel.title}</span>
            {shellModel.subtitle && (
              <span className="text-[11px] font-normal text-slate-400">{shellModel.subtitle}</span>
            )}
          </span>
        </span>
      }
      headerActions={
        <button
          onClick={handlePrint}
          disabled={isPrinting || signing.busy || signing.failed}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-teal-700 px-3 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:pointer-events-none disabled:opacity-50"
        >
          <Printer size={14} />
          <span>{isPrinting ? 'Preparando…' : 'Imprimir'}</span>
        </button>
      }
      size="full"
    >
      {/* Patient info banner */}
      <div className="mb-3 flex items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-white border border-slate-200 text-slate-500">
          <UserRound size={13} />
        </div>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="font-semibold text-slate-800">{shellModel.patientName}</span>
          {shellModel.patientRut && (
            <>
              <span className="text-slate-300">·</span>
              <span className="tabular-nums text-slate-500">{shellModel.patientRut}</span>
            </>
          )}
          {shellModel.patientPathology && (
            <>
              <span className="text-slate-300">·</span>
              <span
                className="max-w-[260px] truncate text-slate-500"
                title={shellModel.patientPathology}
              >
                {shellModel.patientPathology}
              </span>
            </>
          )}
        </div>
      </div>

      {printError && (
        <p
          role="alert"
          className="mb-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] text-rose-700"
        >
          {printError}
        </p>
      )}

      {/* Main content */}
      <div className="flex h-[calc(100vh-180px)] w-full gap-3 pb-2">
        <ImagingSidebar
          documents={IMAGING_DOCUMENT_OPTIONS}
          selectedDoc={selectedDoc}
          setSelectedDoc={setSelectedDoc}
          requestingPhysician={requestingPhysician}
          setRequestingPhysician={setRequestingPhysician}
          toolMode={toolMode}
          setToolMode={setToolMode}
          marks={marks}
          handleUndoMark={handleUndoMark}
          signing={signing}
          onConfigureSignature={signatureUid ? () => setSignatureDialogOpen(true) : undefined}
          hasCustomSignaturePlacement={hasCustomSignaturePlacement}
          onResetSignaturePlacement={resetSignaturePlacement}
        />
        <ImagingViewer
          selectedDoc={selectedDoc}
          patient={patient}
          debouncedPhysician={debouncedPhysician}
          handleCanvasClick={handleCanvasClick}
          marks={marks}
          setMarks={setMarks}
          activeText={activeText}
          setActiveText={setActiveText}
          signatureUrl={signing.signature.url}
          stampUrl={signing.stamp.url}
          signatureBox={signatureBox}
          stampBox={stampBox}
          onSignatureBoxChange={updateSignatureBox}
          onStampBoxChange={updateStampBox}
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
