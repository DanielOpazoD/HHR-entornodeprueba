import { useId, useRef, useState, type FormEvent } from 'react';
import { Save } from 'lucide-react';

import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { getActiveHospitalId } from '@/constants/firestorePaths';
import { useAuth } from '@/context/AuthContext';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { useTransferPaperworkPolicy } from '../hooks/useTransferPaperworkPolicy';
import {
  transferPaperworkPacks,
  type TransferPaperworkField,
} from '../services/transfer-paperwork/catalog';
import {
  getTransferPaperworkFieldModes,
  resolveTransferPaperworkFieldRule,
  type TransferPaperworkConfiguration,
  type TransferPaperworkDocumentConfiguration,
  type TransferPaperworkFieldMode,
  type TransferPaperworkFieldRule,
} from '../services/transfer-paperwork/configuration';
import { TransferPaperworkPolicyConflictError } from '../services/transfer-paperwork/policyStore';
import { getInstitutionalSuggestions } from '../services/transfer-paperwork/institutionalSuggestions';

const inputClass =
  'min-h-10 w-full rounded-md border border-slate-400 bg-white px-2.5 py-2 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 aria-invalid:border-red-700';

const modeLabels: Record<TransferPaperworkFieldMode, string> = {
  visible: 'Mostrar',
  hidden: 'Omitir',
  fixed: 'Fijar valor institucional',
};

interface FieldSettingProps {
  field: TransferPaperworkField;
  rule: TransferPaperworkFieldRule | undefined;
  validate: boolean;
  onChange: (rule: TransferPaperworkFieldRule | undefined) => void;
}

function FieldSetting({ field, rule, validate, onChange }: FieldSettingProps) {
  const id = useId();
  const modes = getTransferPaperworkFieldModes(field);
  const mode = rule?.mode ?? 'visible';
  const invalid =
    validate && rule?.mode === 'fixed' && !resolveTransferPaperworkFieldRule(field, rule);

  if (modes.length === 1) {
    return (
      <div className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(9rem,1.1fr)_minmax(9rem,1fr)_minmax(0,1.4fr)] sm:items-start">
        <p className="text-sm font-medium text-slate-800">{field.label}</p>
        <p className="text-sm text-slate-600">Visible · campo protegido</p>
      </div>
    );
  }

  const changeMode = (value: string) => {
    if (value === 'hidden') onChange({ mode: 'hidden' });
    else if (value === 'fixed') onChange({ mode: 'fixed', value: '' });
    else onChange(undefined);
  };

  return (
    <div className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(9rem,1.1fr)_minmax(9rem,1fr)_minmax(0,1.4fr)] sm:items-start">
      <label htmlFor={id} className="block text-sm font-medium text-slate-800 sm:pt-2.5">
        {field.label}
      </label>
      <select
        id={id}
        name={field.key}
        className={inputClass}
        value={mode}
        onChange={event => changeMode(event.target.value)}
      >
        {modes.map(option => (
          <option value={option} key={option}>
            {modeLabels[option]}
          </option>
        ))}
      </select>
      {rule?.mode === 'fixed' && (
        <div>
          <label htmlFor={`${id}-value`} className="sr-only">
            Valor fijo para {field.label}
          </label>
          <input
            id={`${id}-value`}
            name={`${field.key}-fixed-value`}
            type="text"
            value={rule.value}
            required
            autoComplete="off"
            maxLength={field.maxLength ?? 250}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? `${id}-error` : undefined}
            className={inputClass}
            onChange={event => onChange({ mode: 'fixed', value: event.target.value })}
          />
          {invalid && (
            <p id={`${id}-error`} className="mt-1 text-sm text-red-700">
              Escribe un valor institucional de una línea.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

interface DraftPolicy {
  revision: number;
  configuration: TransferPaperworkConfiguration;
}

function updateFieldRule(
  configuration: TransferPaperworkConfiguration,
  packId: string,
  documentId: string,
  key: string,
  rule: TransferPaperworkFieldRule | undefined
): TransferPaperworkConfiguration {
  const updated = { ...configuration };
  const documents = { ...updated[packId] };
  const fields = { ...documents[documentId] };
  if (rule) fields[key] = rule;
  else delete fields[key];

  if (Object.keys(fields).length) documents[documentId] = fields;
  else delete documents[documentId];

  if (Object.keys(documents).length) updated[packId] = documents;
  else delete updated[packId];
  return updated;
}

function validatePolicy(configuration: TransferPaperworkConfiguration) {
  const normalized: Record<string, Record<string, TransferPaperworkDocumentConfiguration>> = {};
  for (const pack of transferPaperworkPacks) {
    for (const document of pack.documents) {
      const rules = configuration[pack.id]?.[document.id];
      if (!rules) continue;
      const fields: Record<string, TransferPaperworkFieldRule> = {};
      for (const field of document.fields) {
        const candidate = rules[field.key];
        if (!candidate) continue;
        const rule = resolveTransferPaperworkFieldRule(field, candidate);
        if (!rule)
          return { invalid: { packId: pack.id, documentId: document.id, label: field.label } };
        fields[field.key] = rule;
      }
      if (Object.keys(fields).length) (normalized[pack.id] ??= {})[document.id] = fields;
    }
  }
  return { configuration: normalized };
}

function TransferPaperworkSettingsEditor() {
  const { policy, revision, status, error: loadError, save } = useTransferPaperworkPolicy();
  const [draft, setDraft] = useState<DraftPolicy>();
  const [selectedPackId, setPackId] = useState('');
  const [selectedDocumentId, setDocumentId] = useState('');
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [validate, setValidate] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [message, setMessage] = useState('');
  const busy = useRef(false);
  const id = useId();

  const pack =
    transferPaperworkPacks.find(item => item.id === selectedPackId) ?? transferPaperworkPacks[0];
  const document =
    pack?.documents.find(item => item.id === selectedDocumentId) ?? pack?.documents[0];
  const stale = conflict || (draft !== undefined && draft.revision !== revision);

  if (!pack || !document) return <p>Sin formularios de traslado disponibles.</p>;

  const rules = (draft?.configuration ?? policy)[pack.id]?.[document.id];
  const suggestions = getInstitutionalSuggestions(document, rules);

  const suggestInstitutionalValues = () => {
    setDraft(previous => {
      let configuration = previous?.configuration ?? policy;
      for (const [key, rule] of Object.entries(suggestions)) {
        configuration = updateFieldRule(configuration, pack.id, document.id, key, rule);
      }
      return { revision: previous?.revision ?? revision, configuration };
    });
    setMessage(
      'Sugerencias incorporadas al borrador. Revisa los contactos y guarda para compartirlos.'
    );
    setSaveError('');
  };

  const updateRule = (key: string, rule: TransferPaperworkFieldRule | undefined) => {
    setMessage('');
    setSaveError('');
    setDraft(previous => ({
      revision: previous?.revision ?? revision,
      configuration: updateFieldRule(
        previous?.configuration ?? policy,
        pack.id,
        document.id,
        key,
        rule
      ),
    }));
  };

  const discard = () => {
    setDraft(undefined);
    setConflict(false);
    setValidate(false);
    setSaveError('');
    setMessage('Cambios descartados.');
  };

  const saveDraft = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || status !== 'ready' || stale || busy.current) return;
    const result = validatePolicy(draft.configuration);
    if (result.invalid) {
      setPackId(result.invalid.packId);
      setDocumentId(result.invalid.documentId);
      setSaveError(`Revisa el ajuste de «${result.invalid.label}» antes de guardar.`);
      setValidate(true);
      return;
    }

    busy.current = true;
    setSaving(true);
    setSaveError('');
    setMessage('');
    try {
      await save(result.configuration, draft.revision);
      setDraft(undefined);
      setValidate(false);
      setMessage('Configuración de formularios guardada.');
    } catch (error) {
      if (error instanceof TransferPaperworkPolicyConflictError) setConflict(true);
      else setSaveError('No se pudo guardar la configuración. Puedes volver a intentarlo.');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-4">
      <header>
        <h2 id={`${id}-heading`} className="text-base font-bold text-slate-900">
          Campos de los formularios de traslado
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Omitir deja el espacio en blanco. Fijar reemplaza el campo con el valor institucional
          indicado.
        </p>
      </header>
      {status === 'loading' && (
        <p role="status" className="text-sm text-slate-600">
          Cargando configuración de formularios…
        </p>
      )}
      {status === 'error' && (
        <p role="alert" className="rounded-md border border-red-200 px-3 py-2 text-sm text-red-700">
          {loadError || 'No se pudo cargar la configuración de formularios.'}
        </p>
      )}
      <form
        aria-labelledby={`${id}-heading`}
        method="post"
        noValidate
        onSubmit={event => void saveDraft(event)}
        className="space-y-4"
      >
        <fieldset disabled={saving || status !== 'ready'} className="space-y-4">
          <legend className="sr-only">Hospital, documento y campos</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-medium text-slate-800">
              Hospital de destino
              <select
                name="hospital"
                value={pack.id}
                className={inputClass}
                onChange={event => {
                  setPackId(event.target.value);
                  setDocumentId('');
                }}
              >
                {transferPaperworkPacks.map(item => (
                  <option value={item.id} key={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-medium text-slate-800">
              Documento
              <select
                name="document"
                value={document.id}
                className={inputClass}
                onChange={event => setDocumentId(event.target.value)}
              >
                {pack.documents.map(item => (
                  <option value={item.id} key={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {status === 'ready' && Object.keys(suggestions).length > 0 && (
            <div className="space-y-2 rounded-md bg-blue-50 p-3 text-sm text-slate-700">
              <p>
                Los correos revisados repiten estos canales institucionales. Confirma su vigencia
                antes de guardar. Los nombres de profesionales y las respuestas clínicas se
                completan por separado.
              </p>
              <button
                type="button"
                className={buttonClassName('outline')}
                onClick={suggestInstitutionalValues}
              >
                Usar datos institucionales sugeridos
              </button>
            </div>
          )}
          {status === 'ready' && (
            <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
              {document.fields.map(field => (
                <FieldSetting
                  key={field.key}
                  field={field}
                  rule={rules?.[field.key]}
                  validate={validate}
                  onChange={rule => updateRule(field.key, rule)}
                />
              ))}
            </div>
          )}
        </fieldset>
        {(stale || saveError) && (
          <p
            role="alert"
            className="rounded-md border border-red-200 px-3 py-2 text-sm text-red-700"
          >
            {stale
              ? 'La configuración cambió en otra sesión. Descarta los cambios locales para abrir la versión vigente.'
              : saveError}
          </p>
        )}
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white py-3">
          <p role="status" className="text-sm text-slate-700">
            {message || (draft ? 'Cambios sin guardar.' : '')}
          </p>
          <div className="flex flex-wrap gap-2">
            {draft && (
              <button
                type="button"
                className={buttonClassName('outline')}
                disabled={saving}
                onClick={discard}
              >
                Descartar cambios
              </button>
            )}
            <button
              type="submit"
              disabled={!draft || stale || saving || status !== 'ready'}
              className={buttonClassName('primary')}
            >
              <Save size={16} aria-hidden="true" />
              {saving ? 'Guardando configuración…' : 'Guardar configuración'}
            </button>
          </div>
        </div>
      </form>
    </section>
  );
}

export function TransferPaperworkSettingsPanel() {
  const { role, currentUser, authorizedUser } = useAuth();
  if (!isAdminAppRole(role)) return null;
  const sessionUserId = authorizedUser?.uid ?? currentUser?.uid;
  return (
    <TransferPaperworkSettingsEditor key={JSON.stringify([getActiveHospitalId(), sessionUserId])} />
  );
}
