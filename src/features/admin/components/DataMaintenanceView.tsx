import React, { Suspense, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { DataMaintenancePanel } from './internal/DataMaintenancePanel';
import { History } from 'lucide-react';
import { useCensusContext } from '@/context/CensusContext';
import { canUseAdminMaintenanceActions } from '@/shared/access/operationalAccessPolicy';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';

const DailyRecordRestorePanel = lazyWithRetry(() =>
  import('./DailyRecordRestorePanel').then(module => ({ default: module.DailyRecordRestorePanel }))
);

export const DataMaintenanceView: React.FC = () => {
  const { currentUser } = useAuth();
  const canUseAdminMaintenance = canUseAdminMaintenanceActions(currentUser?.role);
  const [showRestore, setShowRestore] = useState(false);
  const { fileOps } = useCensusContext();

  return (
    <div className="space-y-4 font-sans pb-8">
      {canUseAdminMaintenance && (
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-teal-700">
                <History size={16} aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Recuperar un día</h2>
                <p className="text-xs text-slate-500">
                  Compara versiones previas de un censo diario y restaura con copia de seguridad.
                </p>
              </div>
            </div>
            <button
              type="button"
              aria-expanded={showRestore}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50"
              onClick={() => setShowRestore(value => !value)}
            >
              <History size={14} className="text-teal-700" aria-hidden="true" />
              {showRestore ? 'Cerrar restauración' : 'Abrir restauración de un día'}
            </button>
          </div>
          {showRestore && (
            <div className="mt-4 border-t border-slate-100 pt-4">
              <Suspense fallback={<p className="text-xs text-slate-500">Cargando restauración…</p>}>
                <DailyRecordRestorePanel />
              </Suspense>
            </div>
          )}
        </section>
      )}
      <DataMaintenancePanel
        onDailyExport={fileOps.handleExportJSON}
        onDailyImport={() => {
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = '.json';
          input.onchange = e => {
            const target = e.target as HTMLInputElement;
            if (target.files && target.files[0]) {
              void fileOps.handleImportFile(target.files[0]);
            }
          };
          input.click();
        }}
      />
    </div>
  );
};
