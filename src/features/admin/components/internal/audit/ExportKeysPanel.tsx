import { MONTH_NAMES } from '@/constants/export';
import React, { useState, useEffect } from 'react';
import { Key, RefreshCw, Calendar, CheckCircle2 } from 'lucide-react';
import clsx from 'clsx';
import { writeClipboardText } from '@/shared/runtime/browserClipboardRuntime';
import { exportPasswordLogger } from '@/features/admin/services/securityLoggers';

export const ExportKeysPanel: React.FC = () => {
  const [passwords, setPasswords] = useState<
    Array<{ date: string; password: string; source?: string; createdAt?: string }>
  >([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const loadPasswords = async () => {
      setLoading(true);
      try {
        // Fetch stored passwords from Firestore
        const { getStoredPasswords } =
          await import('@/features/admin/services/exportPasswordService');
        const storedPasswords = await getStoredPasswords(60); // Last 60 passwords

        setPasswords(
          storedPasswords.map(p => ({
            date: p.date,
            password: p.password,
            source: p.source,
            createdAt: p.createdAt,
          }))
        );
      } catch (error) {
        exportPasswordLogger.error('Failed to load passwords', error);
      } finally {
        setLoading(false);
      }
    };

    loadPasswords();
  }, []);

  const formatDateDisplay = (dateStr: string): string => {
    const [year = '', month = '', day = ''] = dateStr.split('-');
    return `${day} ${MONTH_NAMES[parseInt(month, 10) - 1]?.slice(0, 3)} ${year} `;
  };

  const copyToClipboard = async (password: string) => {
    try {
      await writeClipboardText(password);
    } catch (error) {
      exportPasswordLogger.error('Failed to copy password to clipboard', error);
    }
  };

  if (loading) {
    return (
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-12 text-center">
        <RefreshCw size={28} className="animate-spin text-slate-400 mx-auto mb-3" />
        <p className="text-sm text-slate-500">Cargando claves de exportación...</p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 shrink-0">
            <Key size={18} />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-900">Historial de claves de Excel</h3>
            <p className="text-xs text-slate-500">
              Las claves de los nuevos censos se incluyen en el correo de cada envío.
            </p>
          </div>
        </div>
      </div>

      <div className="p-4">
        {passwords.length === 0 ? (
          <div className="text-center py-12">
            <Key size={40} className="mx-auto text-slate-200 mb-3" />
            <p className="text-slate-500 font-medium">No hay claves anteriores</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {passwords.map(({ date, password, source }) => (
              <div
                key={date}
                className="flex items-center justify-between p-3.5 bg-slate-50 rounded-lg border border-slate-200/80 hover:border-slate-300 transition-colors group"
              >
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <Calendar size={14} className="text-slate-400" />
                    <span className="font-medium text-slate-700">{formatDateDisplay(date)}</span>
                  </div>
                  {source && (
                    <span
                      className={clsx(
                        'text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded w-fit',
                        source === 'email'
                          ? 'bg-indigo-100 text-indigo-600'
                          : 'bg-emerald-100 text-emerald-600'
                      )}
                    >
                      {source === 'email' ? '📧 Correo' : '📥 Descarga'}
                    </span>
                  )}
                </div>
                <button
                  onClick={() => {
                    void copyToClipboard(password);
                  }}
                  className="flex items-center gap-2 px-3 py-1.5 bg-white rounded-lg border border-slate-200 hover:border-rose-300 hover:bg-rose-50 transition-all font-mono text-sm font-bold text-rose-600 group-hover:shadow-sm"
                  title="Clic para copiar"
                >
                  {password}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="p-4 border-t border-slate-100 bg-emerald-50/50">
        <div className="flex items-center gap-2 text-emerald-700 text-xs font-medium">
          <CheckCircle2 size={14} />
          <span>
            Las claves se guardan permanentemente en Firestore. Si necesita una clave antigua,
            siempre estará disponible aquí.
          </span>
        </div>
      </div>
    </div>
  );
};
