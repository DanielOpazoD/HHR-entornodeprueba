import { useState } from 'react';
import { rutUsername } from '@/services/auth/nursingPasswordPolicy';
import './individualAccounts.css';
import { Search, KeyRound, Pencil, RotateCcw, ShieldOff, ShieldCheck, Trash2 } from 'lucide-react';
import type { NursingAccount } from '@/services/auth/nursingAccountService';
import { resolveRoleAccess } from '@/shared/access/roleAccessMatrix';
const accountIconButtonClass =
  'inline-flex size-8 shrink-0 items-center justify-center rounded-md transition hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:opacity-40';

export type AccountAction =
  'approve_setup' | 'reset' | 'repair_reset' | 'suspend' | 'enable' | 'delete';
const statuses: Record<NursingAccount['status'], string> = {
  provisioning: 'Preparando',
  pending: 'Primer ingreso pendiente',
  setting_password: 'Configurando clave',
  active: 'Habilitado',
  suspended: 'Deshabilitado',
  retired: 'Eliminado',
};
function isDeleted(account: NursingAccount) {
  return account.status === 'retired' && !!account.deletedAt && !account.recoveryRequired;
}

const filters = [
  ['all', 'Todos'],
  ['active', 'Activos'],
  ['pending', 'Pendientes'],
  ['suspended', 'Deshabilitados'],
  ['deleted', 'Eliminados'],
] as const;

export default function IndividualAccountsTable({
  accounts,
  currentUid,
  busy,
  onEdit,
  onAction,
}: {
  accounts: NursingAccount[];
  currentUid?: string;
  busy: boolean;
  onEdit: (account: NursingAccount) => void;
  onAction: (account: NursingAccount, action: AccountAction) => void;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const group = (key: string) =>
    accounts.filter(account =>
      key === 'deleted'
        ? isDeleted(account)
        : !isDeleted(account) && (key === 'all' || account.status === key)
    );
  const term = search.trim().toLowerCase();
  const rut = rutUsername(term);
  const visible = group(filter).filter(
    account =>
      account.name.toLowerCase().includes(term) ||
      account.recoveryEmail?.toLowerCase().includes(term) ||
      (!!rut && rutUsername(account.rut).includes(rut))
  );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Filtrar por estado" className="flex flex-wrap gap-0.5">
          {filters.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              className="rounded-md px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 aria-pressed:bg-teal-50 aria-pressed:font-semibold aria-pressed:text-teal-800 aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-teal-200"
              onClick={() => setFilter(key)}
            >
              {label} <span className="ml-1 tabular-nums">{group(key).length}</span>
            </button>
          ))}
        </div>
        <label className="relative min-w-0 w-full sm:w-56">
          <Search
            size={14}
            aria-hidden="true"
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
          />
          <input
            className="w-full rounded-lg border border-slate-200 py-1.5 pr-2 pl-8 text-[13px] focus:outline-teal-600"
            aria-label="Buscar funcionario"
            type="search"
            autoComplete="off"
            placeholder="Nombre, RUT o correo"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </label>
      </div>
      {group('pending').length > 0 && (
        <p className="text-xs text-slate-600">
          Primer ingreso con RUT sin dígito verificador. Pulsa Actualizar y compara la referencia
          con la pantalla del funcionario antes de aprobar.
        </p>
      )}
      <div
        className="account-registry rounded-lg border border-slate-200"
        role="region"
        aria-label="Lista de funcionarios"
      >
        <table className="w-full table-fixed text-left text-[13px] leading-4 text-slate-700">
          <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              {['Funcionario y RUT', 'Correo de recuperación', 'Rol', 'Estado', 'Acciones'].map(
                label => (
                  <th key={label} scope="col" className="px-2 py-2 font-semibold last:text-right">
                    {label}
                  </th>
                )
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.map(account => (
              <tr key={account.uid} className="align-middle hover:bg-slate-50/50">
                <th scope="row" className="font-semibold text-slate-900">
                  <span>{account.name}</span>
                  <span className="block text-xs font-normal tabular-nums text-slate-500">
                    {account.rut}
                  </span>
                </th>
                <td>
                  {account.recoveryEmail ? (
                    <span className="text-xs">
                      {account.recoveryEmail.slice(0, account.recoveryEmail.indexOf('@') + 1)}
                      <wbr />
                      {account.recoveryEmail.slice(account.recoveryEmail.indexOf('@') + 1)}
                    </span>
                  ) : (
                    <span className="text-slate-500 text-xs">Sin registrar</span>
                  )}
                </td>
                <td className="text-balance">{resolveRoleAccess(account.role).label}</td>
                <td>
                  <span
                    className={`inline-flex rounded-md px-1.5 py-0.5 text-xs font-medium ${account.status === 'active' ? 'bg-emerald-50 text-emerald-800' : account.status === 'suspended' || account.status === 'retired' ? 'bg-slate-100 text-slate-600' : 'bg-amber-50 text-amber-800'}`}
                  >
                    {account.status === 'retired' && !account.deletedAt
                      ? 'Acceso retirado (anterior)'
                      : account.status === 'retired' &&
                          (account.recoveryRequired || !account.deletedAt)
                        ? 'Eliminación pendiente'
                        : statuses[account.status]}
                  </span>
                  {account.status === 'pending' && !account.recoveryRequired && (
                    <div className="mt-1 text-xs text-slate-600">
                      {!account.setupRequest ? (
                        'Sin solicitud'
                      ) : account.setupRequest.approved ? (
                        'Solicitud aprobada'
                      ) : (
                        <button
                          type="button"
                          className="rounded bg-teal-700 px-2 py-1.5 font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                          disabled={busy || currentUid === account.uid}
                          onClick={() => onAction(account, 'approve_setup')}
                        >
                          Aprobar {account.setupRequest.id.slice(0, 8).toUpperCase()}
                        </button>
                      )}
                    </div>
                  )}
                  {account.recoveryRequired && (
                    <p className="mt-2 text-xs text-amber-800">Operación interrumpida</p>
                  )}
                </td>
                <td className="text-right">
                  <div className="inline-flex flex-wrap items-center justify-end">
                    {account.uid === currentUid ? (
                      <span className="text-xs text-slate-500">Tu cuenta</span>
                    ) : (
                      account.status !== 'retired' && (
                        <>
                          <button
                            className={`${accountIconButtonClass} text-slate-600`}
                            disabled={
                              busy ||
                              account.recoveryRequired ||
                              account.status === 'setting_password'
                            }
                            onClick={() => onEdit(account)}
                            type="button"
                            aria-label="Modificar"
                            title="Modificar nombre y rol"
                          >
                            <Pencil size={14} aria-hidden="true" />
                          </button>
                          <button
                            className={
                              accountIconButtonClass +
                              (account.status === 'pending'
                                ? ' bg-teal-50 text-teal-800 hover:bg-teal-100'
                                : ' text-slate-600')
                            }
                            disabled={
                              busy ||
                              (account.status === 'setting_password' && !account.recoveryRequired)
                            }
                            onClick={() =>
                              onAction(account, account.recoveryRequired ? 'repair_reset' : 'reset')
                            }
                            type="button"
                            aria-label={
                              account.status === 'pending' ? 'Reiniciar primer ingreso' : 'Resetear'
                            }
                            title={
                              account.status === 'pending'
                                ? 'Reiniciar primer ingreso'
                                : 'Restablecer contraseña'
                            }
                          >
                            {account.status === 'pending' ? (
                              <KeyRound size={15} aria-hidden="true" />
                            ) : (
                              <RotateCcw size={15} aria-hidden="true" />
                            )}
                          </button>
                          {account.status === 'suspended' ? (
                            <button
                              className={`${accountIconButtonClass} text-slate-600`}
                              disabled={busy || account.recoveryRequired || !account.canEnable}
                              onClick={() => onAction(account, 'enable')}
                              type="button"
                              aria-label="Habilitar"
                              title="Habilitar el ingreso"
                            >
                              <ShieldCheck size={14} aria-hidden="true" />
                            </button>
                          ) : (
                            <button
                              className={`${accountIconButtonClass} text-slate-600`}
                              disabled={busy}
                              onClick={() => onAction(account, 'suspend')}
                              type="button"
                              aria-label="Deshabilitar"
                              title="Deshabilitar el ingreso"
                            >
                              <ShieldOff size={14} aria-hidden="true" />
                            </button>
                          )}
                          <button
                            className={`${accountIconButtonClass} text-red-600 hover:bg-red-50`}
                            disabled={
                              busy ||
                              account.recoveryRequired ||
                              account.status === 'setting_password'
                            }
                            onClick={() => onAction(account, 'delete')}
                            type="button"
                            aria-label="Eliminar"
                            title="Eliminar cuenta de acceso"
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </>
                      )
                    )}
                    {account.status === 'retired' &&
                      (account.recoveryRequired || !account.deletedAt) && (
                        <button
                          className={`${accountIconButtonClass} text-red-600 hover:bg-red-50`}
                          disabled={busy}
                          onClick={() => onAction(account, 'delete')}
                          type="button"
                          aria-label="Completar eliminación"
                          title="Completar eliminación pendiente"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      )}
                  </div>
                </td>
              </tr>
            ))}
            {!visible.length && (
              <tr>
                <td colSpan={5} className="py-10 text-center text-slate-500">
                  {!accounts.length
                    ? 'Aún no hay usuarios por RUT. Usa Nuevo usuario para crear el primero.'
                    : term
                      ? 'No hay usuarios que coincidan con la búsqueda.'
                      : 'No hay usuarios en este grupo.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
