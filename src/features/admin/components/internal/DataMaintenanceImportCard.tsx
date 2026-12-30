import React from 'react';
import { Upload } from 'lucide-react';

interface DataMaintenanceImportCardProps {
  onOpenImport: () => void;
}

export const DataMaintenanceImportCard: React.FC<DataMaintenanceImportCardProps> = ({
  onOpenImport,
}) => (
  <section className="flex flex-col rounded-xl border border-slate-200 bg-white p-4">
    <div className="mb-3 flex items-start gap-2.5">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
        <Upload size={16} aria-hidden="true" />
      </div>
      <div>
        <h2 className="text-sm font-semibold text-slate-900">Importar respaldo por período</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Restaura un respaldo mensual o anual generado desde HHR, validando su estructura antes de
          aplicarlo.
        </p>
      </div>
    </div>

    <div className="mt-auto pt-3">
      <button
        type="button"
        onClick={onOpenImport}
        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50"
      >
        <Upload size={14} aria-hidden="true" />
        Seleccionar archivo
      </button>
    </div>
  </section>
);
