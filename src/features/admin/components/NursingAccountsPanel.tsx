import NewAccountForm, { type NewAccountData } from './NewAccountForm';
import { confirmAdminSession } from '@/services/auth/confirmAdminSession';
import React, { useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import NursingAccountAudit from './NursingAccountAudit';
import IndividualAccountFields, { accountButtonClass } from './IndividualAccountFields';
import IndividualAccountsTable, { type AccountAction } from './IndividualAccountsTable';
import { useAuth } from '@/context/AuthContext';
import { useConfirmDialog } from '@/context/UIContext';
import {
  accountErrorMessage,
  callAccount,
  type NursingAccount,
  type NursingAccountList,
} from '@/services/auth/nursingAccountService';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';

const actionCopy: Record<AccountAction, { title: string; message: string; done: string }> = {
  approve_setup: {
    title: 'Aprobar cuenta',
    message:
      'Confirma en persona que el funcionario realizó el registro y reconoce el correo indicado. Al aprobar podrá ingresar con su clave personal.',
    done: 'Cuenta aprobada. Ya puede ingresar con su RUT y clave personal.',
  },
  reset: {
    title: 'Restablecer acceso',
    message:
      'Se cerrarán las sesiones y se anulará la clave actual. El funcionario usará su RUT sin dígito verificador y deberás aprobar su solicitud.',
    done: 'Acceso restablecido. La clave inicial es el RUT sin dígito verificador. Actualiza la lista para aprobar la solicitud.',
  },
  repair_reset: {
    title: 'Restablecer acceso interrumpido',
    message:
      'Deben haber pasado cinco minutos desde la interrupción. Se restablecerá el primer ingreso con RUT sin dígito verificador y aprobación del administrador.',
    done: 'Acceso recuperado. El funcionario ya puede solicitar su primer ingreso.',
  },
  suspend: {
    title: 'Deshabilitar usuario',
    message:
      'No podrá ingresar y se cerrarán sus sesiones. Podrás habilitarlo nuevamente. Sus registros y autorías se conservan.',
    done: 'Usuario deshabilitado.',
  },
  enable: {
    title: 'Habilitar usuario',
    message:
      'Se recuperará el estado anterior a la suspensión. Si la cuenta estaba por aprobar, seguirá pendiente de aprobación.',
    done: 'Usuario habilitado.',
  },
  delete: {
    title: 'Eliminar usuario',
    message:
      'Se eliminará su cuenta de acceso y el RUT quedará reservado. Para una ausencia temporal, usa Deshabilitar. Sus registros de trabajo y autorías se conservarán, junto con la constancia de eliminación. No podrá ingresar ni habilitarse desde esta lista.',
    done: 'Usuario eliminado. Se conservaron sus registros y autorías.',
  },
};

export default function NursingAccountsPanel({
  onPolicyChange,
}: {
  onPolicyChange?: (enabled: boolean) => void;
}) {
  const { role, currentUser } = useAuth();
  const { confirm } = useConfirmDialog();
  const [list, setList] = useState<NursingAccountList>();
  const [needsAuth, setNeedsAuth] = useState(false);
  const [listError, setListError] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<NursingAccount | null>(null);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const feedback = React.useRef<HTMLDivElement>(null);
  const showList = useCallback(
    (result: NursingAccountList) => {
      setList(result);
      setListError('');
      setNeedsAuth(!!result.writeUntil && result.writeUntil <= Date.now());
      onPolicyChange?.(result.individualOnly);
    },
    [onPolicyChange]
  );

  useEffect(() => {
    if (!isAdminAppRole(role)) return;
    let active = true;
    void callAccount<NursingAccountList>('listNursingAccounts')
      .then(result => {
        if (active) showList(result);
      })
      .catch(reason => {
        if (active) setListError(accountErrorMessage(reason, 'admin-list'));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [showList, role]);

  useEffect(() => {
    if (needsAuth || !list?.writeUntil) return;
    const timer = setTimeout(() => setNeedsAuth(true), Math.max(0, list.writeUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [list, needsAuth]);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 120000);
    return () => clearTimeout(timer);
  }, [message]);

  const run = async (action?: () => Promise<void>, reauth = false) => {
    if (busy) return;
    setBusy(true);
    setError('');
    if (action) setMessage('');
    try {
      if (action) await action();
      try {
        showList(await callAccount<NursingAccountList>('listNursingAccounts'));
      } catch (reason) {
        setListError(accountErrorMessage(reason, 'admin-list'));
        setList(undefined);
      }
    } catch (reason) {
      if ((reason as { details?: { reason?: string } })?.details?.reason === 'recent-login') {
        setNeedsAuth(true);
      } else {
        setError(
          reauth
            ? 'No se pudo confirmar tu identidad. Vuelve a intentarlo.'
            : accountErrorMessage(reason, 'admin-manage')
        );
      }
    } finally {
      setBusy(false);
      feedback.current?.scrollIntoView?.({ block: 'nearest' });
    }
  };
  const locked = busy || needsAuth || !list;
  const accounts = list?.accounts ?? [];
  const create = (data: NewAccountData) => {
    void run(async () => {
      const result = await callAccount<{ username: string }>('createNursingAccount', data);
      setMessage(
        `Cuenta creada. Usuario: ${result.username}. Clave inicial: RUT sin dígito verificador. Cuando te avise en persona, pulsa Actualizar y revisa «Por aprobar».`
      );
      setShowCreate(false);
    });
  };
  const manage = async (account: NursingAccount, action: AccountAction) => {
    if (locked) return;
    const copy = actionCopy[action];
    if (
      !(await confirm({
        title: `${copy.title} · ${account.name} · ${account.rut}`,
        message:
          action === 'approve_setup'
            ? `Correo de recuperación: ${account.recoveryEmail}. ${copy.message}`
            : action === 'enable' && account.requiresInitialPasswordOnEnable
              ? 'La cuenta volverá a primer ingreso pendiente. Deberás aprobar su solicitud.'
              : action === 'reset' && account.status === 'suspended'
                ? 'Se retirará la suspensión. El funcionario usará el RUT sin dígito verificador y deberás aprobar su solicitud.'
                : copy.message,
        confirmText: copy.title,
        cancelText: 'Cancelar',
        variant: 'info',
      }))
    )
      return;
    void run(async () => {
      await callAccount('manageNursingAccount', {
        uid: account.uid,
        action,
        ...(action === 'approve_setup' ? { approvalVersion: account.approvalVersion } : {}),
      });
      setEditing(null);
      setMessage(copy.done);
    });
  };
  const saveEdit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing || locked) return;
    void run(async () => {
      await callAccount('manageNursingAccount', {
        uid: editing.uid,
        action: 'update',
        name: editing.name,
        role: editing.role,
      });
      setEditing(null);
      setMessage(
        editing.status === 'awaiting_approval'
          ? 'Cambios guardados. La cuenta sigue por aprobar.'
          : editing.status === 'pending'
            ? 'Cambios guardados. Pide al funcionario que vuelva a ingresar con su RUT.'
            : 'Nombre y rol actualizados. El usuario deberá volver a ingresar.'
      );
    });
  };
  const cutover = async () => {
    if (
      !(await confirm({
        title: 'Usar sólo cuentas individuales y los dos accesos Google',
        message:
          'Los demás accesos antiguos dejarán de entrar a HHR. Se comprobarán ambos Google y se conservarán identidades e históricos, sin borrar cuentas de otras aplicaciones. Completa antes el piloto.',
        confirmText: 'Retirar accesos antiguos a HHR',
        cancelText: 'Volver',
        variant: 'info',
      }))
    )
      return;
    void run(async () => {
      await callAccount('enableIndividualAccounts');
      setMessage('Accesos individuales habilitados; los dos Google se conservan.');
    });
  };
  if (!isAdminAppRole(role)) return null;
  return (
    <section
      className="mb-3 min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-2.5 sm:p-4"
      aria-labelledby="nursing-accounts-title"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2
            id="nursing-accounts-title"
            className="text-lg font-semibold tracking-tight text-slate-900"
          >
            Usuarios del equipo
          </h2>
        </div>
        <div className="flex flex-wrap gap-1.5 [&_button]:rounded-lg [&_button]:px-2.5 [&_button]:py-1.5 [&_button]:text-xs">
          <button className={accountButtonClass} disabled={busy} onClick={() => void run()}>
            <RefreshCw size={16} aria-hidden="true" />
            Actualizar
          </button>
          <button
            className="inline-flex items-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
            disabled={locked}
            onClick={() => {
              setEditing(null);
              setShowCreate(!showCreate);
              setError('');
              setMessage('');
            }}
          >
            <Plus size={16} aria-hidden="true" />
            Nuevo usuario
          </button>
        </div>
      </div>
      <div ref={feedback} className="space-y-2 empty:hidden">
        {message && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-lg bg-teal-50 p-3 text-sm text-teal-950"
          >
            <span>{message}</span>
            <button className={accountButtonClass} onClick={() => setMessage('')}>
              Ocultar
            </button>
          </div>
        )}
        {error && (
          <div role="alert" className="text-sm text-red-800">
            {error}
          </div>
        )}
        {listError && (
          <div role="alert" className="flex items-center gap-3 text-sm text-amber-900">
            {listError}
            <button className={accountButtonClass} disabled={busy} onClick={() => void run()}>
              Reintentar
            </button>
          </div>
        )}
        {busy && !list && <p>Cargando usuarios…</p>}
        {needsAuth && currentUser && (
          <form
            className="flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950"
            onSubmit={event => {
              event.preventDefault();
              const form = event.currentTarget;
              const password = String(new FormData(form).get('password') || '');
              form.reset();
              void run(() => confirmAdminSession(currentUser.uid, password), true);
            }}
          >
            <span className="flex-1">
              Puedes consultar el listado. Para hacer cambios, confirma tu identidad cada 15
              minutos.
            </span>
            {currentUser.uid.startsWith('hhrn_') && (
              <input
                type="password"
                name="password"
                aria-label="Tu contraseña actual"
                placeholder="Tu contraseña actual"
                autoComplete="current-password"
                required
                disabled={busy}
                className="rounded-lg border border-amber-200 bg-white p-2"
              />
            )}
            <button className={accountButtonClass} disabled={busy}>
              {currentUser.uid.startsWith('hhrn_') ? 'Confirmar identidad' : 'Confirmar con Google'}
            </button>
          </form>
        )}
      </div>
      {showCreate && (
        <NewAccountForm
          accounts={accounts}
          busy={busy}
          locked={locked}
          onCreate={create}
          onCancel={() => {
            setShowCreate(false);
            setError('');
          }}
        />
      )}
      {editing && (
        <form
          onSubmit={saveEdit}
          aria-label={`Modificar usuario: ${editing.name}`}
          className="grid gap-x-3 gap-y-2 rounded-lg border border-teal-200 bg-teal-50/40 px-3 py-2.5 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] [&_input]:mt-1 [&_input]:py-1.5 [&_label]:text-xs [&_select]:mt-1 [&_select]:py-1.5"
        >
          <h3 className="col-span-full text-sm font-semibold text-slate-900">
            Modificar usuario · {editing.rut}
          </h3>
          <IndividualAccountFields
            name={editing.name}
            role={editing.role}
            onName={value => setEditing({ ...editing, name: value })}
            onRole={value => setEditing({ ...editing, role: value })}
            disabled={busy}
          />
          <div className="flex items-end gap-2 sm:col-span-2 xl:col-span-1 [&_button]:py-1.5 [&_button]:text-xs">
            <button
              disabled={locked}
              className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
            >
              Guardar cambios
            </button>
            <button
              type="button"
              disabled={busy}
              className={accountButtonClass}
              onClick={() => setEditing(null)}
            >
              Cancelar
            </button>
          </div>
          <p className="col-span-full text-xs text-slate-500">
            {editing.status === 'awaiting_approval'
              ? 'La cuenta seguirá pendiente de aprobación.'
              : editing.status === 'pending'
                ? 'Al guardar se cancela cualquier solicitud pendiente. El funcionario deberá iniciar el ingreso otra vez.'
                : 'Deberá volver a ingresar para aplicar los cambios.'}
          </p>
        </form>
      )}
      {list && (
        <>
          <IndividualAccountsTable
            accounts={accounts}
            currentUid={currentUser?.uid}
            busy={locked}
            onEdit={account => {
              setEditing(account);
              setShowCreate(false);
              setError('');
              setMessage('');
              feedback.current?.parentElement?.scrollIntoView?.({ block: 'start' });
            }}
            onAction={(account, action) => void manage(account, action)}
          />
          <NursingAccountAudit events={list.recentAudit} accounts={accounts} />
          <details className="border-t border-slate-200 pt-2 text-xs">
            <summary className="cursor-pointer text-slate-500">
              Opciones de transición de accesos
            </summary>
            <div className="pt-3">
              {list.individualOnly ? (
                <p>Acceso limitado a cuentas individuales activas y los dos Google protegidos.</p>
              ) : (
                <button
                  disabled={locked}
                  onClick={() => void cutover()}
                  className="rounded border border-amber-600 p-2 text-amber-900"
                >
                  Finalizar migración de accesos antiguos
                </button>
              )}
            </div>
          </details>
        </>
      )}
    </section>
  );
}
