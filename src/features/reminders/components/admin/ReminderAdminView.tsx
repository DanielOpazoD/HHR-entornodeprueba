import React from 'react';
import { BellRing, Eye, Pencil, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { ReminderCard } from '@/features/reminders/components/ReminderCard';
import { ReminderFormModal } from '@/features/reminders/components/admin/ReminderFormModal';
import { ReminderReadStatusTable } from '@/features/reminders/components/admin/ReminderReadStatusTable';
import { useReminderAdmin } from '@/features/reminders/hooks/useReminderAdmin';
import { mayBeAdminRole } from '@/shared/access/operationalAccessPolicy';

export const ReminderAdminView: React.FC = () => {
  const { role } = useAuth();
  const {
    reminders,
    loading,
    loadError,
    retryLoadReminders,
    processing,
    isFormOpen,
    formReminder,
    openCreateForm,
    openEditForm,
    closeForm,
    saveReminder,
    deleteReminder,
    receiptsReminder,
    readReceipts,
    receiptsLoading,
    receiptsError,
    openReadStatus,
    retryReadStatus,
    closeReadStatus,
  } = useReminderAdmin();

  if (!mayBeAdminRole(role)) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-rose-200 bg-white p-6 text-center">
        <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-rose-50 text-rose-600">
          <BellRing size={18} aria-hidden="true" />
        </div>
        <h1 className="text-base font-semibold text-slate-900">Acceso restringido</h1>
        <p className="mt-1.5 text-xs text-slate-500">
          Solo jefatura o administración puede gestionar avisos al personal.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4 font-sans pb-8">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-teal-700">
            <BellRing size={16} aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-sm font-semibold text-slate-900">Avisos al personal</h1>
            <p className="text-xs text-slate-500">
              Recordatorios por rol, turno y vigencia con confirmación de lectura.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={openCreateForm}
          className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-teal-800"
        >
          <Plus size={14} aria-hidden="true" />
          Nuevo aviso
        </button>
      </header>

      {loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={retryLoadReminders}
            className="inline-flex items-center justify-center rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100"
          >
            Reintentar
          </button>
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs font-medium text-slate-500">
          Cargando avisos…
        </div>
      ) : reminders.length === 0 ? (
        loadError ? null : (
          <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-8 text-center text-xs text-slate-500">
            No hay avisos creados. Usa &quot;Nuevo aviso&quot; para publicar el primero.
          </div>
        )
      ) : (
        <div className="space-y-3">
          {reminders.map(reminder => (
            <div key={reminder.id} className="space-y-2">
              <ReminderCard reminder={reminder} />
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => void openReadStatus(reminder)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  <Eye size={13} aria-hidden="true" />
                  Lecturas
                </button>
                <button
                  type="button"
                  onClick={() => openEditForm(reminder)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  <Pencil size={13} aria-hidden="true" />
                  Editar
                </button>
                <button
                  type="button"
                  disabled={processing}
                  onClick={() => void deleteReminder(reminder)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Trash2 size={13} aria-hidden="true" />
                  Eliminar
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {isFormOpen && (
        <ReminderFormModal
          isOpen
          reminder={formReminder}
          processing={processing}
          onClose={closeForm}
          onSubmit={saveReminder}
        />
      )}

      {receiptsReminder && (
        <ReminderReadStatusTable
          reminder={receiptsReminder}
          receipts={readReceipts}
          loading={receiptsLoading}
          error={receiptsError}
          onRetry={retryReadStatus}
          onClose={closeReadStatus}
        />
      )}
    </div>
  );
};

export default ReminderAdminView;
