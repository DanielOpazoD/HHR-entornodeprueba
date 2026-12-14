import React from 'react';
import { Search, UserPlus, Edit2, Trash2 } from 'lucide-react';
import { UserRoleMap } from '@/features/admin/services/roleService';
import { resolveRoleAccess } from '@/shared/access/roleAccessMatrix';

interface RoleTableProps {
  roles: UserRoleMap;
  loading: boolean;
  editingEmail: string | null;
  onEdit: (email: string, role: string) => void;
  onDelete: (email: string) => void;
}

export const RoleTable: React.FC<RoleTableProps> = ({
  roles,
  loading,
  editingEmail,
  onEdit,
  onDelete,
}) => {
  const rolesCount = Object.keys(roles).length;
  const sortedRoles = Object.entries(roles).sort(([left], [right]) => left.localeCompare(right));

  return (
    <div className="bg-white rounded-xl border border-slate-200 min-w-0 flex flex-col h-full">
      <div className="px-2 py-2 bg-slate-50/50 border-b border-slate-100 flex flex-wrap gap-1 items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-800 flex items-center gap-2.5">
          <Search size={18} className="text-slate-400" />
          Cuentas Autorizadas
        </h2>
        <div className="bg-white px-3 py-1.5 border border-slate-100 rounded-full text-[10px] font-black text-indigo-600 uppercase shadow-sm tracking-widest">
          {rolesCount} Registros
        </div>
      </div>

      {loading ? (
        <div className="flex-1 flex flex-col items-center justify-center p-4">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-indigo-600 mb-4 opacity-30"></div>
          <span className="text-slate-300 font-bold uppercase tracking-[0.4em] text-[9px]">
            Sincronizando con Firestore
          </span>
        </div>
      ) : rolesCount === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-4 text-center">
          <div className="bg-slate-50 w-20 h-20 rounded-full flex items-center justify-center mx-auto mb-5 border-4 border-dashed border-slate-100">
            <UserPlus className="text-slate-200" size={40} />
          </div>
          <h3 className="text-xl font-black text-slate-800">No hay configuraciones</h3>
          <p className="text-slate-400 max-w-sm mx-auto mt-2 font-medium text-sm">
            Usa el formulario para agregar accesos por correo institucional.
          </p>
        </div>
      ) : (
        <div className="min-w-0">
          <table className="w-full table-fixed text-left">
            <colgroup>
              <col className="w-[39%]" />
              <col className="w-[29%]" />
              <col className="w-[32%]" />
            </colgroup>
            <thead>
              <tr className="bg-slate-50/10">
                <th className="px-2 py-2 text-[10px] font-semibold text-slate-500 uppercase [overflow-wrap:anywhere] border-b border-slate-50">
                  Correo
                </th>
                <th className="px-2 py-2 text-[10px] font-semibold text-slate-500 uppercase [overflow-wrap:anywhere] border-b border-slate-50">
                  Acceso
                </th>
                <th className="px-2 py-2 text-[10px] font-semibold text-slate-500 uppercase [overflow-wrap:anywhere] text-right border-b border-slate-50">
                  Acciones
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {sortedRoles.map(([userEmail, role]) => {
                const roleAccess = resolveRoleAccess(role);
                const canEditRole = roleAccess.assignableInRoleManagement;
                return (
                  <tr
                    key={userEmail}
                    className={`transition-all duration-300 ${editingEmail === userEmail ? 'bg-indigo-50' : 'hover:bg-slate-50/50'}`}
                  >
                    <td className="px-2 py-2 align-middle">
                      <div
                        className="font-medium text-slate-700 text-xs leading-tight [overflow-wrap:anywhere]"
                        title={userEmail}
                      >
                        {userEmail}
                      </div>
                    </td>
                    <td className="px-2 py-2 align-middle">
                      <div className="space-y-1">
                        <div
                          className={`px-1 py-1 rounded-md text-[10px] font-semibold inline-block max-w-full [overflow-wrap:anywhere] border ${roleAccess.badgeClassName}`}
                        >
                          {roleAccess.badgeLabel}
                        </div>
                        {!canEditRole && (
                          <p className="text-[10px] font-bold text-amber-600">
                            Rol legacy no editable
                          </p>
                        )}
                      </div>
                    </td>
                    <td className="px-2 py-2 align-middle">
                      <div className="flex flex-wrap items-center justify-end gap-1">
                        <button
                          onClick={() => onEdit(userEmail, role)}
                          disabled={!canEditRole}
                          title={
                            canEditRole
                              ? 'Editar acceso'
                              : 'Este rol legacy debe eliminarse y reasignarse con un rol canónico.'
                          }
                          className={`flex items-center gap-1 px-1.5 py-1.5 border rounded-md transition-colors font-medium text-xs ${
                            canEditRole
                              ? 'bg-white text-indigo-600 border-slate-100 hover:bg-indigo-600 hover:text-white hover:border-indigo-600'
                              : 'bg-slate-100 text-slate-400 border-slate-100 cursor-not-allowed shadow-none'
                          }`}
                        >
                          <Edit2 size={12} /> Editar
                        </button>
                        <button
                          onClick={() => onDelete(userEmail)}
                          className="flex items-center gap-1 px-1.5 py-1.5 bg-white text-rose-500 border border-slate-100 hover:bg-rose-600 hover:text-white hover:border-rose-600 rounded-md transition-colors font-medium text-xs"
                        >
                          <Trash2 size={12} /> Quitar
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
