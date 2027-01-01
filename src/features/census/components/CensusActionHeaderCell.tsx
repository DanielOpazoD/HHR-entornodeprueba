import React from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { ClipboardList, Compass } from 'lucide-react';
import { ResizableHeader } from '@/features/census/components/ResizableHeader';
import { useClinicalExplorerLaunch } from './clinical-explorer/clinicalExplorerLaunch';
import { useActiveFeature } from '@/hooks/useActiveFeature';

const NursingWorkSheetDialog = lazyWithRetry(() =>
  import('./NursingWorkSheetDialog').then(module => ({ default: module.NursingWorkSheetDialog }))
);

interface CensusActionHeaderCellProps {
  specialist?: boolean;
  width: number;
  responsiveShare?: string;
  isEditMode: boolean;
  onResize: (width: number) => void;
  headerClassName: string;
}

/** Specialist views omit nursing staff and retain their clinical explorer shortcut. */
export const CensusActionHeaderCell: React.FC<CensusActionHeaderCellProps> = ({
  specialist = false,
  width,
  responsiveShare,
  isEditMode,
  onResize,
  headerClassName,
}) => {
  const [showGuide, setShowGuide] = React.useState(false);
  const clinicalExplorerEnabled = useActiveFeature('clinicalExplorer');
  const launchExplorer = useClinicalExplorerLaunch();

  return (
    <ResizableHeader
      width={width}
      responsiveShare={responsiveShare}
      isEditMode={isEditMode}
      onResize={onResize}
      className={`${headerClassName} print:hidden`}
    >
      {specialist ? (
        clinicalExplorerEnabled ? (
          <button
            type="button"
            onClick={() => launchExplorer?.()}
            disabled={!launchExplorer}
            aria-label="Abrir explorador clínico"
            title={
              launchExplorer
                ? 'Abrir explorador clínico'
                : 'Sin pacientes con RUT y episodio en este censo'
            }
            className="mx-auto grid size-6 place-items-center rounded-md text-slate-400 transition-colors hover:bg-teal-50 hover:text-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400"
          >
            <Compass size={13} aria-hidden="true" />
          </button>
        ) : null
      ) : (
        <>
          <button
            type="button"
            onClick={() => setShowGuide(true)}
            title="Guía de trabajo diario de enfermería"
            aria-label="Guía de trabajo diario de enfermería"
            aria-haspopup="dialog"
            aria-expanded={showGuide}
            className="mx-auto grid size-6 place-items-center rounded-md text-teal-700 transition-colors hover:bg-teal-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            <ClipboardList size={16} aria-hidden="true" />
          </button>
          {showGuide && (
            <React.Suspense fallback={null}>
              <NursingWorkSheetDialog onClose={() => setShowGuide(false)} />
            </React.Suspense>
          )}
        </>
      )}
    </ResizableHeader>
  );
};
