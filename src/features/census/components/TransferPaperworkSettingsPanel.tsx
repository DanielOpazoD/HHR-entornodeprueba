import { useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { Save } from 'lucide-react';
import { PaperworkPageNavigation } from './movements/transfer/PaperworkPageNavigation';
import { groupPaperworkFields } from './movements/transfer/transferPaperworkPages';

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
  updateTransferPaperworkRules,
  validateTransferPaperworkConfiguration,
  type TransferPaperworkFieldMode,
  type TransferPaperworkFieldRule,
} from '../services/transfer-paperwork/configuration';
import { TransferPaperworkPolicyConflictError } from '../services/transfer-paperwork/policyStore';
import { getInstitutionalSuggestions } from '../services/transfer-paperwork/institutionalSuggestions';

const inputClass =
  'min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-base sm:text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 aria-invalid:border-red-700';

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

  const fieldTitle = field.subsection ? `${field.subsection} · ${field.label}` : field.label;

  if (modes.length === 1) {
    return (
      <div className="grid gap-1.5 px-3 py-2 sm:grid-cols-[minmax(9rem,1.1fr)_minmax(9rem,1fr)_minmax(0,1.4fr)] sm:items-center">
        <p className="text-sm font-medium text-slate-800">{fieldTitle}</p>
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
    <div className="grid gap-1.5 px-3 py-2 sm:grid-cols-[minmax(9rem,1.1fr)_minmax(9rem,1fr)_minmax(0,1.4fr)] sm:items-center">
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        {fieldTitle}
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

const normalizeSearch = (value: string) =>
  value
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('es');

function TransferPaperworkSettingsEditor() {
  const { policy, revision, status, error: loadError, save } = useTransferPaperworkPolicy();
  const [draft, setDraft] = useState<DraftPolicy>();
  const [selectedPackId, setPackId] = useState('');
  const [selectedDocumentId, setDocumentId] = useState('');
  const [pageId, setPageId] = useState('');
  const [search, setSearch] = useState('');
  const form = useRef<HTMLFormElement>(null);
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
  const query = normalizeSearch(search);
  const matching = query
    ? document.fields.filter(field =>
        normalizeSearch(`${field.subsection ?? ''} ${field.label}`).includes(query)
      )
    : document.fields;
  const pages = groupPaperworkFields(matching);
  const page = pages.find(item => item.id === pageId) ?? pages[0];
  const resetSearch = () => {
    setSearch('');
    setPageId('');
  };
  const suggestions = getInstitutionalSuggestions(document, rules);

  const editRules = (
    changes: Readonly<Record<string, TransferPaperworkFieldRule | undefined>>,
    notice = ''
  ) => {
    setMessage(notice);
    setSaveError('');
    setDraft(previous => ({
      revision: previous?.revision ?? revision,
      configuration: updateTransferPaperworkRules(
        previous?.configuration ?? policy,
        pack.id,
        document.id,
        changes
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
    const result = validateTransferPaperworkConfiguration(draft.configuration);
    if (result.invalid) {
      const invalid = result.invalid;
      flushSync(() => {
        setPackId(invalid.packId);
        setDocumentId(invalid.document.id);
        setSearch('');
        setPageId(
          groupPaperworkFields(invalid.document.fields).find(item =>
            item.fields.some(field => field.key === invalid.field.key)
          )?.id ?? ''
        );
        setSaveError(`Revisa el ajuste de «${invalid.field.label}» antes de guardar.`);
        setValidate(true);
      });
      form.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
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
    <section aria-labelledby={`${id}-heading`} className="space-y-2">
      <header>
        <h2 id={`${id}-heading`} className="text-base font-bold text-slate-900">
          Campos de los formularios de traslado
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Omitir deja el espacio en blanco. Un valor fijo se completa automáticamente para este
          hospital y documento.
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
        ref={form}
        aria-labelledby={`${id}-heading`}
        method="post"
        noValidate
        onSubmit={event => void saveDraft(event)}
        className="space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          {status === 'ready' && Object.keys(suggestions).length > 0 && (
            <button
              type="button"
              disabled={saving || stale}
              className={buttonClassName('outline', 'sm', 'mr-auto')}
              onClick={() =>
                editRules(
                  suggestions,
                  'Sugerencias incorporadas al borrador. Revisa los contactos y guarda para compartirlos.'
                )
              }
            >
              Usar datos institucionales sugeridos
            </button>
          )}
          <div className="flex flex-wrap gap-2">
            {draft && (
              <button
                type="button"
                className={buttonClassName('outline', 'sm')}
                disabled={saving}
                onClick={discard}
              >
                Descartar cambios
              </button>
            )}
            <button
              type="submit"
              disabled={!draft || stale || saving || status !== 'ready'}
              className={buttonClassName('primary', 'sm')}
            >
              <Save size={16} aria-hidden="true" />
              {saving ? 'Guardando configuración…' : 'Guardar configuración'}
            </button>
          </div>
        </div>
        <fieldset disabled={saving || status !== 'ready'} className="space-y-2.5">
          <legend className="sr-only">Hospital, documento y campos</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-medium text-slate-800">
              Hospital de destino
              <select
                name="hospital"
                value={pack.id}
                className={inputClass}
                onChange={event => {
                  setPackId(event.target.value);
                  setDocumentId('');
                  resetSearch();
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
                onChange={event => {
                  setDocumentId(event.target.value);
                  resetSearch();
                }}
              >
                {pack.documents.map(item => (
                  <option value={item.id} key={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {status === 'ready' && (
            <div className="space-y-2">
              <label className="grid min-w-0 max-w-sm gap-1 text-xs font-semibold text-slate-600">
                Buscar campo
                <input
                  type="search"
                  name="search-field"
                  value={search}
                  autoComplete="off"
                  placeholder="Nombre del campo"
                  className={inputClass}
                  onChange={event => {
                    setSearch(event.target.value);
                    setPageId('');
                  }}
                />
              </label>
              {page && (
                <PaperworkPageNavigation
                  pages={pages}
                  current={page}
                  onSelect={item => setPageId(item.id)}
                />
              )}
            </div>
          )}
          {status === 'ready' &&
            (page ? (
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
                {page.fields.map(field => (
                  <FieldSetting
                    key={field.key}
                    field={field}
                    rule={rules?.[field.key]}
                    validate={validate}
                    onChange={rule => editRules({ [field.key]: rule })}
                  />
                ))}
              </div>
            ) : (
              <p role="status" className="p-2 text-sm text-slate-600">
                Sin campos que coincidan con la búsqueda.
              </p>
            ))}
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
        <p role="status" className="text-xs text-slate-700 empty:hidden">
          {message || (draft ? 'Cambios sin guardar.' : '')}
        </p>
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
