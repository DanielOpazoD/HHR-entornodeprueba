import React, { lazy, Suspense, useState } from 'react';
const NursingAccountsPanel = lazy(() => import('./NursingAccountsPanel'));
import { X, CheckCircle2, AlertCircle, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useRoleManagement } from '@/features/admin/hooks/useRoleManagement';
import { AccessRestricted } from './internal/AccessRestricted';
import { RoleAccessPreview } from './internal/RoleAccessPreview';
import { RoleForm } from './internal/RoleForm';
import { RoleTable } from './internal/RoleTable';
import { DeleteRoleModal } from './internal/DeleteRoleModal';
import { mayBeAdminRole } from '@/shared/access/operationalAccessPolicy';

const RoleManagementPanel: React.FC = () => {
  const { role: authRole, currentUser } = useAuth();
  const [individualOnly, setIndividualOnly] = useState<boolean>();
  const [showLegacy, setShowLegacy] = useState(false);
  // If authRole is definitively NOT admin (and not undefined/loading), show blocked
  if (!mayBeAdminRole(authRole)) {
    return <AccessRestricted />;
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-[1200px] p-2 sm:p-3">
      <h1 className="sr-only">Usuarios y permisos</h1>
      <Suspense fallback={<p>Cargando usuarios…</p>}>
        <NursingAccountsPanel key={currentUser?.uid} onPolicyChange={setIndividualOnly} />
      </Suspense>

      {individualOnly === false && (
        <details
          onToggle={event => setShowLegacy(event.currentTarget.open)}
          className="rounded-lg border border-slate-200 bg-white p-3"
        >
          <summary className="cursor-pointer text-sm font-semibold text-slate-600">
            Accesos Google y permisos anteriores
          </summary>
          {showLegacy && <LegacyPermissions />}
        </details>
      )}
    </div>
  );
};

function LegacyPermissions() {
  const {
    roles,
    loading,
    email,
    setEmail,
    selectedRole,
    setSelectedRole,
    editingEmail,
    processing,
    message,
    setMessage,
    deleteConfirm,
    setDeleteConfirm,
    isValidEmail,
    loadRoles,
    handleSubmit,
    handleEdit,
    resetForm,
    handleDeleteClick,
    confirmDelete,
  } = useRoleManagement();

  return (
    <>
      <p className="my-3 text-sm text-slate-500">
        Sección de compatibilidad. Los usuarios por RUT se administran arriba.
      </p>
      <button
        onClick={loadRoles}
        disabled={loading}
        className="flex items-center gap-2 px-3 py-1.5 bg-white border border-slate-100 rounded-xl text-slate-400 font-bold text-[11px] hover:bg-slate-50 transition-all active:scale-95"
      >
        <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
        Actualizar Lista
      </button>
      {/* Notifications */}
      {message && (
        <div
          className={`p-3.5 mb-5 rounded-2xl border flex items-center gap-3 shadow-sm animate-in zoom-in-95 duration-300 ${
            message.type === 'success'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-100'
              : 'bg-rose-50 text-rose-700 border-rose-100'
          }`}
        >
          {message.type === 'success' ? <CheckCircle2 size={20} /> : <AlertCircle size={20} />}
          <span className="flex-1 font-bold text-xs tracking-tight">{message.text}</span>
          <button
            onClick={() => setMessage(null)}
            className="p-1 hover:bg-black/5 rounded-full transition-transform active:scale-90"
            aria-label="Cerrar"
          >
            <X size={16} />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* FORM COLUMN */}
        <div className="xl:col-span-4 space-y-4">
          <RoleForm
            email={email}
            setEmail={setEmail}
            selectedRole={selectedRole}
            setSelectedRole={setSelectedRole}
            editingEmail={editingEmail}
            processing={processing}
            isValidEmail={isValidEmail}
            onReset={resetForm}
            onSubmit={handleSubmit}
          />

          <RoleAccessPreview role={selectedRole} />

          <div className="bg-blue-50/50 p-4 rounded-2xl border border-blue-100/60 shadow-inner">
            <div className="flex gap-3">
              <ShieldAlert size={22} className="text-blue-500 shrink-0 mt-0.5" />
              <div>
                <p className="text-[11px] text-blue-800 leading-relaxed font-bold mb-1.5 uppercase tracking-wider">
                  Modelo de acceso
                </p>
                <p className="text-[10px] text-blue-700 leading-snug font-semibold">
                  Estos permisos corresponden a los accesos Google anteriores a la transición. Las
                  cuentas individuales se gestionan en el panel superior.
                </p>
                <p className="text-[10px] text-blue-700/80 leading-snug font-semibold italic mt-2">
                  Conéctate para consultar y guardar cambios de acceso.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* TABLE COLUMN */}
        <div className="xl:col-span-8">
          <RoleTable
            roles={roles}
            loading={loading}
            editingEmail={editingEmail}
            onEdit={handleEdit}
            onDelete={handleDeleteClick}
          />
        </div>
      </div>

      {/* Confirmation Modal */}
      {Boolean(deleteConfirm) && (
        <DeleteRoleModal
          email={deleteConfirm}
          processing={processing}
          onClose={() => setDeleteConfirm(null)}
          onConfirm={confirmDelete}
        />
      )}
    </>
  );
}

export default RoleManagementPanel;
