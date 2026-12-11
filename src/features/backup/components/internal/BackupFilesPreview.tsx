import React, { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';

import { BaseModal } from '@/components/shared/BaseModal';
import { PdfViewerModal } from '@/features/backup/components/PdfViewerModal';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import type { BackupType } from '@/shared/contracts/backupFileBrowser';
import { readBackupDownloadUrl } from '@/services/backup/backupStorageRuntimeSupport';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import type { BaseStoredFile } from '@/types/backupArtifacts';
import { resolveClinicalErrorMessage } from '@/utils/errorPresentation';

const ExcelViewerModal = React.lazy(() =>
  import('@/features/backup/components/ExcelViewerModal').then(module => ({
    default: module.ExcelViewerModal,
  }))
);

interface BackupFilesPreviewProps {
  previewFile: BaseStoredFile;
  selectedBackupType: BackupType;
  onClose: () => void;
}

export const BackupFilesPreview: React.FC<BackupFilesPreviewProps> = ({
  previewFile,
  selectedBackupType,
  onClose,
}) => {
  const generation = useSessionEpoch();
  const isCurrent = sessionEpochGuard(generation);
  const link = useQuery({
    queryKey: ['backups', 'preview', generation, previewFile.fullPath],
    queryFn: ({ signal }) =>
      readBackupDownloadUrl(previewFile.fullPath, () => isCurrent() && !signal.aborted),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
  });
  const url = link.data;
  useEffect(() => {
    if (!url || !url.startsWith('blob:')) return undefined;
    return () => {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    };
  }, [url]);
  if (!url) {
    return (
      <BaseModal isOpen onClose={onClose} title={previewFile.name}>
        {link.isError ? (
          <p role="alert">
            {resolveClinicalErrorMessage(
              link.error,
              'No se pudo abrir el respaldo. Intenta nuevamente.'
            )}
          </p>
        ) : (
          <p role="status">Abriendo respaldo…</p>
        )}
      </BaseModal>
    );
  }

  const onDownload = () => {
    if (isCurrent()) defaultBrowserWindowRuntime.open(url, '_blank', 'noopener,noreferrer');
  };
  if (previewFile.name.endsWith('.xlsx')) {
    return (
      <React.Suspense fallback={null}>
        <ExcelViewerModal
          fileName={previewFile.name}
          downloadUrl={url}
          onClose={onClose}
          onDownload={onDownload}
          canDownload={true}
          subtitle={
            selectedBackupType === 'census'
              ? 'Censo diario Hospital Hanga Roa'
              : 'Cierre CUDYR mensual Hospital Hanga Roa'
          }
        />
      </React.Suspense>
    );
  }

  return (
    <PdfViewerModal
      fileName={previewFile.name}
      url={url}
      onClose={onClose}
      onDownload={onDownload}
    />
  );
};
