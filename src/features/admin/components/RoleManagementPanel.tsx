import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import React, { lazy, Suspense, useState } from 'react';
const NursingAccountsPanel = lazy(() => import('./NursingAccountsPanel'));
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  FileText,
  PencilLine,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { useAuth } from '@/context/AuthContext';
import { useRoleManagement } from '@/features/admin/hooks/useRoleManagement';
import { AccessRestricted } from './internal/AccessRestricted';
import { RoleForm } from './internal/RoleForm';
import { RoleTable } from './internal/RoleTable';
import { mayBeAdminRole } from '@/shared/access/operationalAccessPolicy';
import { resolveRoleAccess } from '@/shared/access/roleAccessMatrix';

interface RoleAccessPreviewProps {
  role: string;
}

const RoleAccessPreview: React.FC<RoleAccessPreviewProps> = ({ role }) => {
  const access = resolveRoleAccess(role);

  return (
    <div className="bg-slate-950 text-white rounded-[1.75rem] p-5 shadow-xl">
      <div className="flex items-center gap-2.5 mb-4">
        <ShieldCheck size={18} className="text-cyan-300" />
        <h3 className="text-sm font-black uppercase tracking-[0.18em] text-cyan-100">
          Vista previa del rol
        </h3>
      </div>

      <div className="space-y-4">
        <div>
          <p className="text-[10px] uppercase tracking-[0.18em] text-slate-400 font-black mb-1">
            Perfil
          </p>
          <p className="text-sm font-bold text-white">{access.label}</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="rounded-2xl border border-white/10 bg-white/5 px-3 py-3">
            <div className="flex items-center gap-2 text-cyan-200 mb-2">
              <Eye size={14} />
              <span className="text-[10px] font-black uppercase tracking-[0.16em]">Módulos</span>
            </div>
            <p className="text-xs font-semibold text-slate-100 leading-snug">
              {access.modules.length > 0 ? access.modules.join(', ') : 'Sin módulos visibles'}
            </p>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/5 px-3 py-3">
            <div className="flex items-center gap-2 text-emerald-200 mb-2">
              <PencilLine size={14} />
              <span className="text-[10px] font-black uppercase tracking-[0.16em]">Edición</span>
            </div>
            <p className="text-xs font-semibold text-slate-100 leading-snug">
              {access.canEdit.length > 0 ? access.canEdit.join(', ') : 'Solo lectura'}
            </p>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/5 px-3 py-3">
            <div className="flex items-center gap-2 text-violet-200 mb-2">
              <FileText size={14} />
              <span className="text-[10px] font-black uppercase tracking-[0.16em]">
                Docs clínicos
              </span>
            </div>
            <p className="text-xs font-semibold text-slate-100 leading-snug">
              {access.canEditClinicalDocumentDrafts
                ? 'Puede editar borradores'
                : access.canReadClinicalDocuments
                  ? 'Lectura solamente'
                  : 'Sin acceso'}
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-cyan-500/20 bg-cyan-500/10 px-3 py-3 text-[11px] font-semibold text-cyan-50 leading-snug">
          Login general: {access.generalLoginAllowed ? 'habilitado' : 'no aplica'}.
          {access.specialistRestrictedMedicalAccess
            ? ' Este perfil usa handoff médico restringido por día actual.'
            : ' Este perfil usa el flujo estándar según su policy.'}
        </div>
      </div>
    </div>
  );
};

interface DeleteRoleModalProps {
  email: string | null;
  processing: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

const DeleteRoleModal: React.FC<DeleteRoleModalProps> = ({
  email,
  processing,
  onClose,
  onConfirm,
}) => {
  return (
    <BaseModal
      isOpen={!!email}
      onClose={() => !processing && onClose()}
      closeOnBackdrop={false}
      title="Confirmar Acción Crítica"
      icon={<Trash2 size={24} />}
      headerIconColor="text-rose-500"
      size="md"
    >
      <div className="p-2 space-y-6">
        <div className="bg-rose-50 p-8 rounded-[2.5rem] flex flex-col items-center text-center gap-5 border-2 border-rose-100 shadow-inner">
          <div className="bg-white p-5 rounded-full shadow-lg shadow-rose-100">
            <ShieldAlert className="text-rose-500" size={36} />
          </div>
          <div>
            <p className="text-[10px] font-black text-rose-400 uppercase tracking-widest mb-1.5">
              Revocación de Acceso
            </p>
            <h3 className="text-xl font-black text-rose-800 leading-tight">
              ¿Deseas eliminar a{' '}
              <span className="block underline decoration-rose-200 mt-1">{email}</span>?
            </h3>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <button
            onClick={onClose}
            disabled={processing}
            className={buttonClassName('secondary', 'lg')}
          >
            Cancelar
          </button>
          <button
            onClick={onConfirm}
            disabled={processing}
            className={buttonClassName('danger', 'lg')}
          >
            {processing ? (
              <div className="h-5 w-5 border-2 border-white/20 border-t-white rounded-full animate-spin"></div>
            ) : (
              'Sí, Borrar'
            )}
          </button>
        </div>
      </div>
    </BaseModal>
  );
};

const RoleManagementPanel: React.FC = () => {
  const { role: authRole, currentUser } = useAuth();
  const epoch = useSessionEpoch();
  if (!mayBeAdminRole(authRole)) {
    return <AccessRestricted />;
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-[1200px] p-2 sm:p-3">
      <h1 className="sr-only">Usuarios y permisos</h1>
      <Suspense fallback={<p>Cargando usuarios…</p>}>
        <NursingAccountsPanel key={epoch + ':' + currentUser?.uid}>
          <LegacyAccess />
        </NursingAccountsPanel>
      </Suspense>
    </div>
  );
};

function LegacyAccess() {
  const [open, setOpen] = useState(false);
  return (
    <details
      onToggle={event => setOpen(event.currentTarget.open)}
      className="rounded-lg border border-slate-200 bg-white p-3"
    >
      <summary className="cursor-pointer text-sm font-semibold text-slate-600">
        Accesos Google y permisos anteriores
      </summary>
      {open && <LegacyPermissions />}
    </details>
  );
}

function LegacyPermissions() {
  const { form, table, deletion, message, dismissMessage, loadRoles } = useRoleManagement();

  return (
    <>
      <p className="my-3 text-sm text-slate-500">
        Sección de compatibilidad. Los usuarios por RUT se administran arriba.
      </p>
      <button
        onClick={loadRoles}
        disabled={table.loading}
        className="flex items-center gap-2 px-3 py-1.5 bg-white border border-slate-100 rounded-xl text-slate-400 font-bold text-[11px] hover:bg-slate-50 transition-all active:scale-95"
      >
        <RefreshCw size={12} className={table.loading ? 'animate-spin' : ''} />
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
            onClick={dismissMessage}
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
          <RoleForm {...form} />

          <RoleAccessPreview role={form.selectedRole} />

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
          <RoleTable {...table} />
        </div>
      </div>

      {deletion.email && <DeleteRoleModal {...deletion} />}
    </>
  );
}

export default RoleManagementPanel;
