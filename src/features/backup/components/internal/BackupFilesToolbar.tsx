import React from 'react';
import {
  BarChart3,
  LayoutGrid,
  LayoutList,
  List,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Wand2,
  type LucideIcon,
} from 'lucide-react';
import clsx from 'clsx';

import { Breadcrumbs } from './BackupDriveItems';
import type { BackupType } from '@/shared/contracts/backupFileBrowser';

const BACKUP_TABS: ReadonlyArray<{ type: BackupType; label: string; icon: LucideIcon }> = [
  { type: 'handoff', label: 'Entregas', icon: MessageSquare },
  { type: 'census', label: 'Censo', icon: LayoutList },
  { type: 'cudyr', label: 'CUDYR', icon: BarChart3 },
];

interface BackupFilesToolbarProps {
  selectedBackupType: BackupType;
  path: string[];
  viewMode: 'grid' | 'list';
  setViewMode: (value: 'grid' | 'list') => void;
  searchQuery: string;
  setSearchQuery: (value: string) => void;
  isLoading: boolean;
  isRefetching: boolean;
  canRunMagicBackfill: boolean;
  isMagicBackfilling: boolean;
  magicLabel: string;
  onChangeBackupType: (type: BackupType) => void;
  onBreadcrumbNavigate: (index: number) => void;
  onMagicBackfill: () => void;
  onRefresh: () => void;
}

export const BackupFilesToolbar: React.FC<BackupFilesToolbarProps> = ({
  selectedBackupType,
  path,
  viewMode,
  setViewMode,
  searchQuery,
  setSearchQuery,
  isLoading,
  isRefetching,
  canRunMagicBackfill,
  isMagicBackfilling,
  magicLabel,
  onChangeBackupType,
  onBreadcrumbNavigate,
  onMagicBackfill,
  onRefresh,
}) => (
  <>
    <div className="flex gap-1 rounded-xl border border-slate-200 bg-white p-1.5">
      {BACKUP_TABS.map(({ type, label, icon: Icon }) => (
        <button
          key={type}
          type="button"
          onClick={() => onChangeBackupType(type)}
          className={clsx(
            'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition-colors',
            selectedBackupType === type
              ? 'bg-teal-50 font-semibold text-teal-800'
              : 'font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          )}
        >
          <Icon
            size={14}
            className={selectedBackupType === type ? 'text-teal-700' : 'text-slate-400'}
          />
          {label}
        </button>
      ))}
    </div>

    <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 md:flex-row md:items-center">
      <Breadcrumbs path={path} onNavigate={onBreadcrumbNavigate} />

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onMagicBackfill}
          disabled={!canRunMagicBackfill || isMagicBackfilling}
          className={clsx(
            'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors',
            canRunMagicBackfill && !isMagicBackfilling
              ? 'border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100'
              : 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400'
          )}
          title="Respaldo masivo de fechas faltantes del mes"
        >
          {isMagicBackfilling ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <Wand2 size={13} />
          )}
          <span className="hidden lg:inline">{magicLabel}</span>
          <span className="lg:hidden">Mágico</span>
        </button>

        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="Buscar en esta carpeta..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50/70 py-1.5 pl-8 pr-3 text-xs font-medium outline-none transition-colors focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/20 md:w-48 lg:w-60"
            value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
          />
        </div>

        <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            className={clsx(
              'rounded-md p-1.5 transition-colors',
              viewMode === 'grid'
                ? 'bg-white text-teal-700 shadow-sm'
                : 'text-slate-400 hover:text-slate-600'
            )}
            aria-label="Vista cuadrícula"
          >
            <LayoutGrid size={15} />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={clsx(
              'rounded-md p-1.5 transition-colors',
              viewMode === 'list'
                ? 'bg-white text-teal-700 shadow-sm'
                : 'text-slate-400 hover:text-slate-600'
            )}
            aria-label="Vista lista"
          >
            <List size={15} />
          </button>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          className={clsx(
            'rounded-lg border border-slate-200 p-1.5 transition-colors',
            isRefetching ? 'bg-teal-50 text-teal-700' : 'text-slate-500 hover:bg-slate-50'
          )}
          title="Refrescar"
          disabled={isLoading}
        >
          <RefreshCw size={15} className={isRefetching ? 'animate-spin' : ''} />
        </button>
      </div>
    </div>
  </>
);
