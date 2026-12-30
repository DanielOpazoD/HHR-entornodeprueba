import { useState } from 'react';
import { History } from 'lucide-react';

import { ClinicalDocumentVersionHistory } from '@/features/clinical-documents/components/ClinicalDocumentVersionHistory';
import { useIsClinicalDocumentsMinimized } from '@/features/clinical-documents/components/ClinicalDocumentsMinimizedContext';
import type {
  ClinicalDocumentVersionMeta,
  ClinicalDocumentVersionSectionSnapshot,
} from '@/domain/clinical-documents/entities';

interface ClinicalDocumentVersionBadgeProps {
  currentVersion: number;
  versionHistory: ClinicalDocumentVersionMeta[];
  canRestoreSection?: boolean;
  onRestoreSection?: (
    section: Pick<ClinicalDocumentVersionSectionSnapshot, 'sectionId' | 'title' | 'content'>
  ) => void;
}

export const ClinicalDocumentVersionBadge: React.FC<ClinicalDocumentVersionBadgeProps> = ({
  currentVersion,
  versionHistory,
  canRestoreSection = false,
  onRestoreSection,
}) => {
  const [showHistory, setShowHistory] = useState(false);
  const isMinimized = useIsClinicalDocumentsMinimized();

  return (
    <>
      <button
        type="button"
        onClick={e => {
          e.stopPropagation();
          setShowHistory(true);
        }}
        className="flex min-h-5 shrink-0 items-center gap-1 rounded px-1 text-[10px] tabular-nums text-slate-500 hover:bg-white hover:text-teal-700"
        title="Ver historial de versiones"
      >
        <History size={11} aria-hidden="true" />v{currentVersion}
      </button>
      {!isMinimized && showHistory && (
        <ClinicalDocumentVersionHistory
          versions={versionHistory}
          currentVersion={currentVersion}
          canRestoreSection={canRestoreSection}
          onRestoreSection={onRestoreSection}
          onClose={() => setShowHistory(false)}
        />
      )}
    </>
  );
};
