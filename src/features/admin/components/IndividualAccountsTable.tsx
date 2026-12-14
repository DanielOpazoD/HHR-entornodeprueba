import { useState } from 'react';
import { rutUsername } from '@/services/auth/nursingPasswordPolicy';
import { CLINICAL_TIME_ZONE } from '@/utils/clinicalTimeZone';
import { accountInputClass } from './IndividualAccountFields';
import { Pencil, RotateCcw, ShieldOff, ShieldCheck, Trash2 } from 'lucide-react';
import type { NursingAccount } from '@/services/auth/nursingAccountService';
import { resolveRoleAccess } from '@/shared/access/roleAccessMatrix';
const accountIconButtonClass =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white transition hover:border-slate-300 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:opacity-40';

export type AccountAction = 'reset' | 'repair_reset' | 'suspend' | 'enable' | 'delete';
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

function pendingLabel(account: NursingAccount) {
  const expiry = account.initialPasswordExpiresAt;
  if (!expiry) return 'Sin clave inicial';
  if (expiry <= Date.now()) return 'Clave vencida';
  return (
    'Clave válida hasta ' +
    new Date(expiry).toLocaleString('es-CL', {
      timeZone: CLINICAL_TIME_ZONE,
      hourCycle: 'h23',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  );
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filtrar por estado" className="flex flex-wrap gap-1">
          {filters.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              className="rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 aria-pressed:bg-teal-700 aria-pressed:text-white"
              onClick={() => setFilter(key)}
            >
              {label} <span className="ml-1 tabular-nums">{group(key).length}</span>
            </button>
          ))}
        </div>
        <input
          className={accountInputClass + ' mt-0 w-full sm:w-64'}
          aria-label="Buscar funcionario"
          type="search"
          autoComplete="off"
          placeholder="Nombre, RUT o correo"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
      </div>
      <div
        className="overflow-x-auto rounded-xl border border-slate-200"
        role="region"
        aria-label="Lista de funcionarios"
        tabIndex={0}
      >
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              {['Funcionario', 'RUT', 'Correo de recuperación', 'Rol', 'Estado', 'Acciones'].map(
                label => (
                  <th key={label} scope="col" className="px-2 py-2.5 font-semibold">
                    {label}
                  </th>
                )
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.map(account => (
              <tr key={account.uid} className="align-middle hover:bg-slate-50/50">
                <th
                  scope="row"
                  className="min-w-32 [overflow-wrap:anywhere] px-2 py-2 font-semibold text-slate-900"
                >
                  {account.name}
                </th>
                <td className="whitespace-nowrap px-2 py-2 tabular-nums text-slate-600">
                  {account.rut}
                </td>
                <td className="min-w-28 [overflow-wrap:anywhere] px-2 py-2 text-slate-600">
                  {account.recoveryEmail || <span className="text-slate-400">Sin registrar</span>}
                </td>
                <td className="min-w-28 [overflow-wrap:anywhere] px-2 py-2 text-slate-600">
                  {resolveRoleAccess(account.role).label}
                </td>
                <td className="px-2 py-2">
                  <span
                    className={`inline-flex rounded-xl px-2.5 py-1 text-xs font-medium ${account.status === 'active' ? 'bg-emerald-50 text-emerald-800' : account.status === 'suspended' || account.status === 'retired' ? 'bg-slate-100 text-slate-600' : 'bg-amber-50 text-amber-800'}`}
                  >
                    {account.status === 'retired' && !account.deletedAt
                      ? 'Acceso retirado (anterior)'
                      : account.status === 'retired' &&
                          (account.recoveryRequired || !account.deletedAt)
                        ? 'Eliminación pendiente'
                        : statuses[account.status]}
                  </span>
                  {account.status === 'pending' && !account.recoveryRequired && (
                    <p className="mt-1 text-xs text-slate-600">{pendingLabel(account)}</p>
                  )}
                  {account.recoveryRequired && (
                    <p className="mt-2 text-xs text-amber-800">Operación interrumpida</p>
                  )}
                </td>
                <td className="w-px px-2 py-2">
                  <div className="inline-flex flex-nowrap items-center gap-1 whitespace-nowrap">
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
                                ? ' w-auto px-2 text-teal-800'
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
                              account.status === 'pending' ? 'Generar clave inicial' : 'Resetear'
                            }
                            title="Resetear: generar nueva clave inicial temporal"
                          >
                            <RotateCcw size={14} aria-hidden="true" />
                            {account.status === 'pending' && (
                              <span className="ml-1 text-xs">Generar clave</span>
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
                            className={`${accountIconButtonClass} text-red-700 hover:border-red-200 hover:bg-red-50`}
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
                          className={`${accountIconButtonClass} text-red-700 hover:border-red-200 hover:bg-red-50`}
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
                <td colSpan={6} className="py-10 text-center text-slate-500">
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
