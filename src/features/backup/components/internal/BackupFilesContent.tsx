import React from 'react';
import clsx from 'clsx';
import { AlertTriangle, Folder, RefreshCw } from 'lucide-react';

import { FolderCard } from './BackupDriveItems';
import { HandoffCalendarView } from './HandoffCalendarView';
import { DailyBackupCalendarView } from './DailyBackupCalendarView';
import type { BackupFolder, BackupItem, BackupType } from '@/shared/contracts/backupFileBrowser';
import { formatFileSize, type BaseStoredFile, type StoredPdfFile } from '@/types/backupArtifacts';

interface BackupFilesContentProps {
  items: BackupItem[];
  filteredItems: BackupItem[];
  path: string[];
  selectedBackupType: BackupType;
  viewMode: 'grid' | 'list';
  listingIncomplete?: boolean;
  isLoading: boolean;
  isRefetching: boolean;
  canDelete: boolean;
  onRetry?: () => void;
  onPreviewFile: (file: BaseStoredFile | StoredPdfFile) => void;
  onOpenFolder: (folder: BackupFolder) => void;
  onDownloadFile: (file: BaseStoredFile | StoredPdfFile) => void;
  onDeleteFile: (file: BaseStoredFile | StoredPdfFile) => void;
}

export const BackupFilesContent: React.FC<BackupFilesContentProps> = ({
  items,
  filteredItems,
  listingIncomplete,
  path,
  selectedBackupType,
  viewMode,
  isLoading,
  isRefetching,
  canDelete,
  onRetry,
  onPreviewFile,
  onOpenFolder,
  onDownloadFile,
  onDeleteFile,
}) => {
  if (isLoading && !isRefetching) {
    return (
      <div className="flex flex-col items-center justify-center py-20 animate-pulse">
        <RefreshCw className="w-12 h-12 text-slate-300 animate-spin mb-4" />
        <p className="text-slate-400 font-medium">Buscando archivos...</p>
      </div>
    );
  }

  if (items.length === 0) {
    if (listingIncomplete) {
      return (
        <div
          role="alert"
          className="flex flex-col items-center justify-center gap-3 py-16 px-4 bg-amber-50/70 rounded-3xl border border-amber-200 text-center"
        >
          <AlertTriangle className="w-10 h-10 text-amber-500" aria-hidden="true" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-amber-950 tracking-tight">
              No se pudo comprobar el contenido de esta carpeta.
            </p>
            <p className="text-xs text-amber-800">
              Revisa tu conexión e inténtalo nuevamente para ver los respaldos remotos.
            </p>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100"
            >
              <RefreshCw size={13} aria-hidden="true" />
              Reintentar
            </button>
          )}
        </div>
      );
    }

    return (
      <div className="flex flex-col items-center justify-center py-20 bg-slate-50 rounded-3xl border border-dashed border-slate-200">
        <Folder className="w-16 h-16 text-slate-200 mb-4" />
        <p className="text-slate-400 font-medium tracking-tight">
          No se encontraron respaldos en esta ubicación
        </p>
      </div>
    );
  }

  const [yearSegment, monthSegment] = path;
  if (path.length === 2 && yearSegment !== undefined && monthSegment !== undefined) {
    const currentYear = Number.parseInt(yearSegment, 10);
    const currentMonthName = monthSegment;
    const files = items
      .filter(item => item.type === 'file')
      .map(item => item.data as BaseStoredFile | StoredPdfFile);

    if (selectedBackupType === 'handoff') {
      return (
        <HandoffCalendarView
          files={files as StoredPdfFile[]}
          year={currentYear}
          monthName={currentMonthName}
          onView={file => onPreviewFile(file)}
          onDownload={file => onDownloadFile(file)}
          onDelete={onDeleteFile}
          canDelete={canDelete}
          formatSize={formatFileSize}
        />
      );
    }

    return (
      <DailyBackupCalendarView
        files={files}
        year={currentYear}
        monthName={currentMonthName}
        onView={file => onPreviewFile(file)}
        onDownload={file => onDownloadFile(file)}
        onDelete={onDeleteFile}
        canDelete={canDelete}
        formatSize={formatFileSize}
      />
    );
  }

  const isCompactView = selectedBackupType !== 'handoff';

  return (
    <div
      className={clsx(
        isCompactView ? 'gap-2' : 'gap-4',
        viewMode === 'grid'
          ? isCompactView
            ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5'
            : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
          : 'flex flex-col'
      )}
    >
      {filteredItems
        .filter(item => item.type === 'folder')
        .map(item => {
          const folder = item.data as BackupFolder;
          return (
            <FolderCard key={folder.name} name={folder.name} onClick={() => onOpenFolder(folder)} />
          );
        })}
    </div>
  );
};
