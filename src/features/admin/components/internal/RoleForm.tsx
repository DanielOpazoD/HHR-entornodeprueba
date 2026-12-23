import React from 'react';
import { Edit2, UserPlus, X, AlertCircle, RefreshCw, CheckCircle2 } from 'lucide-react';
import { getManagedRoleOptions } from '@/shared/access/roleAccessMatrix';

interface RoleFormProps {
  email: string;
  setEmail: (email: string) => void;
  selectedRole: string;
  setSelectedRole: (role: string) => void;
  editingEmail: string | null;
  processing: boolean;
  isValidEmail: boolean;
  onReset: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

export const RoleForm: React.FC<RoleFormProps> = ({
  email,
  setEmail,
  selectedRole,
  setSelectedRole,
  editingEmail,
  processing,
  isValidEmail,
  onReset,
  onSubmit,
}) => {
  const roleOptions = getManagedRoleOptions();

  return (
    <div
      className={`bg-white p-5 rounded-xl shadow-sm transition-colors border ${
        editingEmail ? 'border-indigo-400' : 'border-slate-200'
      }`}
    >
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-base font-bold text-slate-800 flex items-center gap-2">
          {editingEmail ? (
            <Edit2 size={18} className="text-indigo-600" />
          ) : (
            <UserPlus size={18} className="text-indigo-600" />
          )}
          {editingEmail ? 'Editar Usuario' : 'Nuevo Acceso'}
        </h2>
        {editingEmail && (
          <button
            type="button"
            onClick={onReset}
            className="text-slate-400 hover:text-rose-600 transition-colors p-1 rounded-md hover:bg-slate-100"
            title="Cancelar edición"
          >
            <X size={18} />
          </button>
        )}
      </div>

      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1.5 px-0.5">
            Correo Institucional
          </label>
          <input
            type="email"
            required
            value={email}
            onChange={e => setEmail(e.target.value.toLowerCase().trim())}
            placeholder="usuario@dominio.cl"
            autoFocus
            className={`w-full px-3.5 py-2.5 border rounded-lg focus:ring-2 focus:ring-indigo-100 outline-none transition-colors font-semibold text-slate-700 placeholder:text-slate-300 text-sm ${
              editingEmail
                ? 'border-indigo-400 bg-indigo-50/10'
                : 'border-slate-200 focus:border-indigo-500 bg-white'
            }`}
          />
          {email && !isValidEmail && (
            <p className="text-[11px] text-rose-600 mt-1.5 px-0.5 font-semibold flex items-center gap-1.5">
              <AlertCircle size={14} /> Correo incompleto o inválido
            </p>
          )}
        </div>

        <div>
          <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1.5 px-0.5">
            Nivel de Permisos
          </label>
          <div className="relative">
            <select
              value={selectedRole}
              disabled={processing}
              onChange={e => setSelectedRole(e.target.value)}
              className="w-full px-3.5 py-2.5 border border-slate-200 rounded-lg focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 outline-none bg-white transition-colors cursor-pointer font-semibold text-slate-700 appearance-none text-sm"
            >
              {roleOptions.map(option => (
                <option key={option.role} value={option.role}>
                  {option.icon} {option.label}
                </option>
              ))}
            </select>
            <div className="absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
              <RefreshCw size={15} />
            </div>
          </div>
        </div>

        <button
          type="submit"
          disabled={processing || !isValidEmail}
          className={`w-full px-4 py-2.5 rounded-lg text-white font-semibold text-xs transition-colors flex items-center justify-center gap-2 ${
            processing || !isValidEmail
              ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
              : editingEmail
                ? 'bg-indigo-600 hover:bg-indigo-700'
                : 'bg-slate-900 hover:bg-slate-800'
          }`}
        >
          {processing ? (
            <div className="h-4 w-4 border-2 border-white/20 border-t-white rounded-full animate-spin"></div>
          ) : (
            <>
              {editingEmail ? <CheckCircle2 size={16} /> : <UserPlus size={16} />}
              {editingEmail ? 'Guardar Cambios' : 'Conceder Acceso'}
            </>
          )}
        </button>
      </form>
    </div>
  );
};
