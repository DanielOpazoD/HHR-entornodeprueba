import { useId, useRef, useState, type FormEvent } from 'react';
import { Download, Files } from 'lucide-react';

import { BaseModal } from '@/components/shared/BaseModal';
import type {
  TransferPaperworkDocument,
  TransferPaperworkField,
} from '@/features/census/services/transfer-paperwork/catalog';
import { TransferPaperworkDownloadError } from '@/features/census/services/transfer-paperwork/downloadError';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

interface TransferPaperworkDialogProps {
  patientName: string;
  hospitalLabel: string;
  documents: readonly TransferPaperworkDocument[];
  sourceValues: Readonly<Record<string, string>>;
  assessments: readonly { label: string; value: string }[];
  initialValues: Readonly<Record<string, string>>;
  onSave?: (values: Record<string, string>) => Promise<boolean>;
  saveLabel?: string;
  saveSuccessMessage?: string;
  onClose: () => void;
}

const fieldClass =
  'min-h-10 w-full rounded-md border border-slate-400 bg-white px-2.5 py-2 text-base text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 read-only:bg-slate-50 aria-invalid:border-red-700';

const secondaryButtonClass =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60';

interface PaperworkInputProps {
  field: TransferPaperworkField;
  id: string;
  value: string;
  imported: boolean;
  readOnly: boolean;
  invalid: boolean;
  onChange: (value: string) => void;
}

function PaperworkInput({
  field,
  id,
  value,
  imported,
  readOnly,
  invalid,
  onChange,
}: PaperworkInputProps) {
  const help = imported
    ? value.trim()
      ? 'Dato del traslado'
      : 'Dato pendiente en el traslado'
    : undefined;
  const controlProps = {
    id,
    name: field.key,
    value,
    'aria-describedby': help ? `${id}-help` : undefined,
    'aria-invalid': invalid || undefined,
    'aria-required': field.required || undefined,
    className: fieldClass,
  };

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {field.label}
        {field.required && <span className="text-xs text-slate-600"> (para descargar)</span>}
      </label>
      {field.options && !readOnly ? (
        <select {...controlProps} onChange={event => onChange(event.target.value)}>
          <option value="">Pendiente</option>
          {field.options.map(option => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : field.multiline ? (
        <textarea
          {...controlProps}
          rows={3}
          readOnly={readOnly}
          maxLength={field.maxLength}
          onChange={event => onChange(event.target.value)}
        />
      ) : (
        <input
          {...controlProps}
          type="text"
          readOnly={readOnly}
          autoComplete="off"
          maxLength={field.maxLength}
          onChange={event => onChange(event.target.value)}
        />
      )}
      {help && (
        <p id={`${id}-help`} className="text-xs text-slate-600">
          {help}
        </p>
      )}
    </div>
  );
}

const missingDocumentFields = (
  document: TransferPaperworkDocument,
  values: Readonly<Record<string, string>>
) => document.fields.filter(field => field.required && !values[field.key]?.trim());

const missingFieldsLabel = (count: number) =>
  count === 1 ? '1 campo requerido pendiente' : `${count} campos requeridos pendientes`;

export function TransferPaperworkDialog({
  patientName,
  hospitalLabel,
  documents,
  sourceValues,
  assessments,
  initialValues,
  onSave,
  saveLabel = 'Guardar borrador',
  saveSuccessMessage = 'Borrador guardado en el traslado.',
  onClose,
}: TransferPaperworkDialogProps) {
  const prefix = useId();
  const [activeDocumentId, setActiveDocumentId] = useState(documents[0]?.id);
  const [values, setValues] = useState(initialValues);
  const [savedValues, setSavedValues] = useState(initialValues);
  const [invalidDocumentId, setInvalidDocumentId] = useState<string>();
  const [busy, setBusy] = useState<'save' | 'download' | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const pending = useRef(false);
  const alert = useRef<HTMLParagraphElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const hasChanges = Object.keys({ ...savedValues, ...values }).some(
    key => (values[key] || '') !== (savedValues[key] || '')
  );
  const reviewedValues = { ...values, ...sourceValues };
  const activeDocument =
    documents.find(document => document.id === activeDocumentId) ?? documents[0];
  const isImported = (key: string) => Object.hasOwn(sourceValues, key);
  const inputId = (key: string) => `${prefix}-${key}`;

  const requestClose = () => {
    if (pending.current) return;
    if (hasChanges) setConfirmClose(true);
    else onClose();
  };

  const updateValue = (key: string, value: string) => {
    setValues(previous => ({ ...previous, [key]: value }));
    setConfirmClose(false);
    setError('');
    setStatus('');
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!onSave || pending.current) return;
    pending.current = true;
    setBusy('save');
    setError('');
    setStatus('');
    try {
      if (!(await onSave({ ...values }))) {
        setError('No se pudo guardar el borrador. Los cambios siguen abiertos para reintentar.');
        return;
      }
      setSavedValues(values);
      setConfirmClose(false);
      setStatus(saveSuccessMessage);
    } catch {
      setError('No se pudo guardar el borrador. Los cambios siguen abiertos para reintentar.');
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };

  const download = async (document: TransferPaperworkDocument) => {
    if (pending.current) return;
    setError('');
    setStatus('');
    const missing = missingDocumentFields(document, reviewedValues);
    if (missing.length > 0) {
      setInvalidDocumentId(document.id);
      setError(`Completa los campos requeridos: ${missing.map(field => field.label).join(', ')}.`);
      const firstEditable = onSave && missing.find(field => !isImported(field.key));
      const target = firstEditable && form.current?.elements.namedItem(firstEditable.key);
      if (target instanceof HTMLElement) target.focus();
      else alert.current?.focus();
      return;
    }

    pending.current = true;
    setBusy('download');
    setInvalidDocumentId(undefined);
    try {
      const { downloadTransferPaperworkDocument } =
        await import('@/features/census/services/transfer-paperwork/download');
      await downloadTransferPaperworkDocument(
        document,
        Object.fromEntries(
          document.fields.map(field => [field.key, reviewedValues[field.key] ?? ''])
        )
      );
      setStatus(
        hasChanges
          ? 'Descarga iniciada. Guarda el borrador para conservar los cambios.'
          : 'Descarga iniciada.'
      );
    } catch (error) {
      setError(
        error instanceof TransferPaperworkDownloadError
          ? error.message
          : `No se pudo preparar ${document.label}. Intenta descargar el archivo de nuevo.`
      );
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };

  return (
    <BaseModal
      isOpen
      onClose={requestClose}
      closeOnBackdrop={false}
      title="Formularios de traslado"
      icon={<Files size={18} aria-hidden="true" />}
      size="lg"
      backdropZIndex={LAYER_Z_INDEX.modal}
      dataTestId="transfer-paperwork-dialog"
    >
      <div id={`${prefix}-patient`} className="mb-4 rounded-lg bg-slate-50 px-4 py-3">
        <p className="text-sm font-semibold text-slate-900">{patientName}</p>
        <p className="text-sm text-slate-700">{hospitalLabel || 'Centro de destino pendiente'}</p>
      </div>

      <form
        ref={form}
        method="post"
        noValidate
        aria-labelledby={`${prefix}-patient`}
        onSubmit={event => void save(event)}
        className="space-y-5"
      >
        {activeDocument ? (
          <>
            <fieldset className="space-y-2" disabled={busy !== null}>
              <legend className="mb-1 text-sm font-semibold text-slate-900">
                Selecciona un documento
              </legend>
              {documents.map(document => {
                const missingCount = missingDocumentFields(document, reviewedValues).length;
                const optionId = `${prefix}-document-${document.id}`;
                return (
                  <div
                    key={document.id}
                    className="flex items-center gap-2 rounded-md border border-slate-200 px-3"
                  >
                    <input
                      id={optionId}
                      name={`${prefix}-document`}
                      type="radio"
                      value={document.id}
                      checked={activeDocument.id === document.id}
                      onChange={() => {
                        setActiveDocumentId(document.id);
                        setError('');
                        setStatus('');
                      }}
                      aria-describedby={`${optionId}-readiness`}
                      className="size-4 accent-blue-700"
                    />
                    <label
                      htmlFor={optionId}
                      className="flex min-h-10 flex-1 cursor-pointer flex-wrap items-center gap-x-1 py-2 text-sm font-medium text-slate-800"
                    >
                      {document.label}{' '}
                      <span className="text-xs text-slate-600">
                        ({document.format.toUpperCase()})
                      </span>
                    </label>
                    <span id={`${optionId}-readiness`} className="text-xs text-slate-600">
                      {missingCount ? missingFieldsLabel(missingCount) : 'Borrador descargable'}
                    </span>
                  </div>
                );
              })}
            </fieldset>

            <fieldset
              disabled={busy !== null}
              className="space-y-3 rounded-lg border border-slate-200 p-3"
            >
              <legend className="px-1 text-sm font-semibold text-slate-900">
                Datos de {activeDocument.label}
              </legend>
              <p className="text-sm text-slate-600">
                Revisa el formulario y completa las respuestas pendientes antes de enviarlo.
              </p>
              {activeDocument.fields.map(field => (
                <PaperworkInput
                  key={field.key}
                  field={field}
                  id={inputId(field.key)}
                  imported={isImported(field.key)}
                  value={reviewedValues[field.key] ?? ''}
                  readOnly={!onSave || isImported(field.key)}
                  invalid={
                    invalidDocumentId === activeDocument.id &&
                    Boolean(field.required) &&
                    !reviewedValues[field.key]?.trim()
                  }
                  onChange={value => updateValue(field.key, value)}
                />
              ))}
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={busy !== null}
                onClick={() => void download(activeDocument)}
              >
                <Download size={16} aria-hidden="true" />
                {busy === 'download'
                  ? 'Preparando archivo…'
                  : `Descargar ${activeDocument.format.toUpperCase()}`}
              </button>
            </fieldset>
          </>
        ) : (
          <p className="text-sm text-slate-700">
            Este centro aún no tiene plantillas de traslado configuradas.
          </p>
        )}

        <fieldset
          disabled={busy !== null}
          className="space-y-3 rounded-lg border border-slate-200 p-3"
        >
          <legend className="px-1 text-sm font-semibold text-slate-900">
            Evaluaciones del episodio
          </legend>
          {assessments.length > 0 ? (
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              {assessments.map(assessment => (
                <div key={assessment.label}>
                  <dt className="font-medium text-slate-700">{assessment.label}</dt>
                  <dd className="text-slate-900">{assessment.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-slate-700">Sin escalas registradas para este episodio.</p>
          )}
          <PaperworkInput
            field={{
              key: 'assessmentNote',
              label: 'Observación de enfermería al traslado',
              multiline: true,
              maxLength: 1500,
            }}
            id={inputId('assessmentNote')}
            value={values.assessmentNote ?? ''}
            imported={false}
            readOnly={!onSave}
            invalid={false}
            onChange={value => updateValue('assessmentNote', value)}
          />
        </fieldset>

        <p ref={alert} role="alert" tabIndex={-1} className="text-sm font-medium text-red-700">
          {error}
        </p>
        <p role="status" className="text-sm text-slate-700">
          {status}
        </p>
        {confirmClose && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            <p role="alert">
              Hay cambios sin guardar. Puedes volver al borrador o cerrar y descartarlos.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={() => setConfirmClose(false)}
                disabled={busy !== null}
              >
                Volver al borrador
              </button>
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={onClose}
                disabled={busy !== null}
              >
                Descartar cambios
              </button>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3">
          <button
            type="button"
            onClick={requestClose}
            disabled={busy !== null}
            className={secondaryButtonClass}
          >
            Cerrar
          </button>
          {onSave && (
            <button
              type="submit"
              disabled={busy !== null}
              className="min-h-10 rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
            >
              {busy === 'save' ? 'Guardando…' : saveLabel}
            </button>
          )}
        </div>
      </form>
    </BaseModal>
  );
}
