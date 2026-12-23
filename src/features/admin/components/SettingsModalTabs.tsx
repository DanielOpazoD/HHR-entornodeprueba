import React from 'react';
import {
  ChevronRight,
  Download,
  PanelsTopLeft,
  RotateCcw,
  TableProperties,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/base/Button';

interface TableTabProps {
  pageMargin: number;
  exportConfig: () => void;
  handleImportClick: () => void;
  handleFileChange: (event: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
  handleReset: () => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  isEditMode: boolean;
  setEditMode: (enabled: boolean) => void;
  updatePageMargin: (value: number) => void;
}

export const SettingsTableTab: React.FC<TableTabProps> = ({
  pageMargin,
  exportConfig,
  fileInputRef,
  handleFileChange,
  handleImportClick,
  handleReset,
  isEditMode,
  setEditMode,
  updatePageMargin,
}) => (
  <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
    <header className="flex items-center gap-2.5 border-b border-slate-100 px-5 py-3.5">
      <div className="rounded-lg bg-slate-100 p-2 text-slate-600">
        <TableProperties size={16} aria-hidden="true" />
      </div>
      <div>
        <h2 className="text-sm font-bold text-slate-800">Tabla del censo</h2>
        <p className="text-xs text-slate-500">Margen lateral y anchos de columnas.</p>
      </div>
    </header>

    <div className="space-y-4 p-5">
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
          <div className="mb-2.5 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-800">Espaciado general</p>
              <p className="text-[11px] text-slate-500">Margen lateral del censo.</p>
            </div>
            <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-semibold tabular-nums text-slate-700">
              {pageMargin}px
            </span>
          </div>
          <input
            type="range"
            aria-label="Espaciado general"
            min="0"
            max="64"
            step="4"
            value={pageMargin}
            onChange={event => updatePageMargin(parseInt(event.target.value, 10))}
            className="w-full cursor-pointer appearance-none rounded-lg bg-slate-200 accent-teal-700"
          />
        </div>

        <button
          type="button"
          onClick={() => setEditMode(!isEditMode)}
          aria-pressed={isEditMode}
          className={`rounded-lg border p-3.5 text-left transition-colors ${
            isEditMode
              ? 'border-teal-300 bg-teal-50/60'
              : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/50'
          }`}
        >
          <div className="mb-1 flex items-center gap-2 text-slate-800">
            <PanelsTopLeft size={15} className="text-teal-700" aria-hidden="true" />
            <span className="text-xs font-semibold">
              {isEditMode ? 'Modo edición activo' : 'Activar modo edición'}
            </span>
          </div>
          <p className="text-[11px] text-slate-500">
            Ajusta anchos de columnas directamente sobre la tabla.
          </p>
        </button>
      </div>

      <details className="group rounded-lg border border-slate-200 bg-slate-50/40">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold text-slate-600 hover:text-slate-900 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            size={14}
            aria-hidden="true"
            className="text-slate-400 transition-transform group-open:rotate-90"
          />
          Avanzado · respaldo y restauración de layout
        </summary>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={exportConfig}
              icon={<Download size={13} />}
            >
              Exportar JSON
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleImportClick}
              icon={<Upload size={13} />}
            >
              Importar JSON
            </Button>
          </div>
          <Button variant="danger" size="sm" onClick={handleReset} icon={<RotateCcw size={13} />}>
            Restablecer columnas
          </Button>
        </div>
      </details>

      {/* Kept outside <details> so programmatic clicks via fileInputRef always work. */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json"
        onChange={handleFileChange}
        className="hidden"
      />
    </div>
  </section>
);
