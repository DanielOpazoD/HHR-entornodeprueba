import React, { useState } from 'react';
import IndividualAccountFields, {
  accountButtonClass,
  accountInputClass,
} from './IndividualAccountFields';
import type { NursingAccount } from '@/services/auth/nursingAccountService';
import { isValidRut } from '@/utils/rutUtils';
import { rutUsername } from '@/services/auth/nursingPasswordPolicy';
import { parseNursingCandidates, type NursingCandidate } from '../domain/nursingCandidates';
import { type ManagedUserRole } from '@/shared/access/roleAccessMatrix';

function NursingCandidateImport({
  existingRuts,
  onSelect,
}: {
  existingRuts: string[];
  onSelect: (row: NursingCandidate) => void;
}) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<NursingCandidate[]>([]);
  const [error, setError] = useState('');
  return (
    <details className="rounded border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Revisar candidatos del mantenedor</summary>
      <p className="my-2">
        Pega hasta 100 filas: nombre; RUT; referencia de origen. Una fila por persona. Se revisan en
        este navegador; no se crean cuentas en lote ni se decide identidad por semejanza de nombres.
      </p>
      <textarea
        aria-label="Candidatos de enfermería"
        value={text}
        onChange={event => setText(event.target.value)}
        maxLength={20000}
        className="h-28 w-full rounded border p-2"
        autoComplete="off"
      />
      <button
        type="button"
        onClick={() => {
          try {
            setRows(parseNursingCandidates(text, existingRuts));
            setError('');
          } catch (failure) {
            setError((failure as Error).message);
          }
        }}
        className="my-2 rounded border px-3 py-1"
      >
        Revisar candidatos
      </button>
      <button
        type="button"
        onClick={() => {
          setText('');
          setRows([]);
          setError('');
        }}
        className="ml-3"
      >
        Limpiar candidatos
      </button>
      {error && <p role="alert">{error}</p>}
      <ul className="max-h-56 overflow-auto">
        {rows.map((row, index) => (
          <li key={index} className="flex items-center justify-between gap-3 border-t py-2">
            <span>
              {row.name} · {row.rut} · {row.issue || row.sourceReference}
            </span>
            <button
              type="button"
              disabled={Boolean(row.issue)}
              className="text-sky-800 disabled:text-slate-400"
              onClick={() => {
                onSelect(row);
                setRows([]);
                setText('');
              }}
            >
              Revisar persona
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

export type NewAccountData = {
  name: string;
  role: ManagedUserRole;
  rut: string;
  identityVerified: boolean;
  sourceReference: string;
};
export default function NewAccountForm({
  accounts,
  busy,
  locked,
  onCreate,
  onCancel,
}: {
  accounts: NursingAccount[];
  busy: boolean;
  locked: boolean;
  onCreate: (data: NewAccountData) => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [accountRole, setAccountRole] = useState<ManagedUserRole>('nurse_hospital');
  const [sourceReference, setSourceReference] = useState('');
  const [rut, setRut] = useState('');
  const [verified, setVerified] = useState(false);

  const create = (event: React.FormEvent) => {
    event.preventDefault();
    if (locked) return;
    if (!/^[1-9]\d{6,7}[0-9k]$/.test(rutUsername(rut)) || !isValidRut(rut)) {
      setError('Revisa el RUT y su dígito verificador.');
      return;
    }
    const existing = accounts.find(a => rutUsername(a.rut) === rutUsername(rut));
    if (existing) {
      setError(
        existing.status === 'retired'
          ? 'Este RUT está reservado por una cuenta eliminada. Su historial se conserva.'
          : 'Este RUT ya está registrado. Busca la cuenta para modificarla o generar una nueva clave.'
      );
      return;
    }

    setError('');
    onCreate({
      name: name.trim(),
      role: accountRole,
      rut,
      identityVerified: verified,
      sourceReference,
    });
  };
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
      <h3 className="mb-4 font-semibold text-slate-800">Crear usuario</h3>
      <form onSubmit={create} className="grid gap-4 sm:grid-cols-2">
        <IndividualAccountFields
          name={name}
          role={accountRole}
          onName={value => {
            setName(value);
            setVerified(false);
          }}
          onRole={setAccountRole}
          disabled={busy}
        />
        <label className="text-sm font-medium text-slate-700">
          RUT con dígito verificador
          <input
            className={accountInputClass}
            value={rut}
            onChange={e => {
              setRut(e.target.value);
              setVerified(false);
            }}
            maxLength={20}
            required
            disabled={busy}
            autoComplete="off"
            placeholder="Ej. 17752753k"
          />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Observación de verificación (opcional)
          <input
            className={accountInputClass}
            value={sourceReference}
            onChange={e => setSourceReference(e.target.value)}
            maxLength={120}
            disabled={busy}
            placeholder="Ej. Identidad confirmada con el funcionario"
          />
          <span className="mt-1 block text-xs font-normal text-slate-500">
            Deja una referencia si consultaste el registro de personal u otro respaldo.
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm text-slate-700 sm:col-span-2">
          <input
            type="checkbox"
            checked={verified}
            onChange={e => setVerified(e.target.checked)}
            required
            disabled={busy}
            className="mt-0.5 h-4 w-4 accent-teal-700"
          />
          Confirmé la identidad, el RUT y que trabaja en el hospital.
        </label>
        <p className="text-xs text-slate-500 sm:col-span-2">
          El funcionario ingresará con el RUT completo y como clave el RUT sin dígito verificador.
          Después de guardar su clave personal y correo, quedará en «Por aprobar» hasta que
          confirmes su registro en persona.
        </p>
        {error && (
          <p role="alert" className="text-sm text-red-800 sm:col-span-2">
            {error}
          </p>
        )}
        <div className="flex gap-2 sm:col-span-2">
          <button
            disabled={locked || !verified}
            className="rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            Crear usuario
          </button>
          <button type="button" disabled={busy} className={accountButtonClass} onClick={onCancel}>
            Cancelar
          </button>
        </div>
      </form>
      <details className="mt-4 border-t border-slate-200 pt-3 text-sm">
        <summary className="cursor-pointer text-slate-600">
          Preparar datos desde una lista de funcionarios
        </summary>
        <NursingCandidateImport
          existingRuts={accounts.map(account => account.rut)}
          onSelect={row => {
            setName(row.name);
            setRut(row.rut);
            setSourceReference(row.sourceReference);
            setVerified(false);
          }}
        />
      </details>
    </div>
  );
}
