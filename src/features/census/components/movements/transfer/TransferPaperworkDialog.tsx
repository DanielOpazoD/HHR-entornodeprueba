import { useId, useRef, useState, type FormEvent } from 'react';
import { Files } from 'lucide-react';

import { BaseModal } from '@/components/shared/BaseModal';
import {
  getTransferPaperworkDocumentStatus,
  type TransferPaperworkAction,
} from '@/features/census/controllers/transferPaperworkController';
import {
  transferPaperworkSharedFields,
  type TransferPaperworkDocument,
  type TransferPaperworkField,
} from '@/features/census/services/transfer-paperwork/catalog';
import {
  getTransferPaperworkConfiguredFieldValue,
  getTransferPaperworkDocumentConfiguration,
  isTransferPaperworkFieldApplicable,
  type TransferPaperworkConfiguration,
  type TransferPaperworkDocumentConfiguration,
} from '@/features/census/services/transfer-paperwork/configuration';
import { TransferPaperworkDownloadError } from '@/features/census/services/transfer-paperwork/templateValues';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import type { TransferPaperworkDraft } from '@/types/domain/movements';
import { resolveTransferPaperworkTemplateValues } from '@/features/census/services/transfer-paperwork/templateValues';
import {
  missingPaperworkFields,
  paperworkSecondaryButtonClass,
  TransferPaperworkChecklist,
  TransferPaperworkConfiguredValues,
  TransferPaperworkDocumentActions,
  TransferPaperworkMilestones,
} from './TransferPaperworkWorkflow';
import { PaperworkInput, TransferPaperworkFieldGroups } from './TransferPaperworkFieldGroups';

interface TransferPaperworkDialogProps {
  patientName: string;
  hospitalLabel: string;
  documents: readonly TransferPaperworkDocument[];
  sourceValues: Readonly<Record<string, string>>;
  assessments: readonly { label: string; value: string }[];
  initialValues: Readonly<Record<string, string>>;
  initialDraft?: TransferPaperworkDraft;
  packId?: string;
  policy?: TransferPaperworkConfiguration;
  policyStatus?: 'loading' | 'ready' | 'error';
  egressConfirmed?: boolean;
  onSave?: (values: Record<string, string>) => Promise<boolean>;
  onAction?: (
    values: Record<string, string>,
    action: TransferPaperworkAction
  ) => Promise<TransferPaperworkDraft | undefined>;
  saveLabel?: string;
  saveSuccessMessage?: string;
  onClose: () => void;
}

const getCommonFields = (
  documents: readonly TransferPaperworkDocument[],
  configurations: ReadonlyMap<string, TransferPaperworkDocumentConfiguration>,
  values: Readonly<Record<string, string>>
) => {
  const firstOccurrences = new Map<string, TransferPaperworkField>();
  const common = new Map<string, TransferPaperworkField>();
  const sharedKeys = new Set<string>();
  for (const document of documents) {
    for (const field of document.fields) {
      if (configurations.get(document.id)?.[field.key]) continue;
      if (!isTransferPaperworkFieldApplicable(field, values, configurations.get(document.id)))
        continue;
      if (field.sharedKey) sharedKeys.add(field.sharedKey);
      const first = common.get(field.key) ?? firstOccurrences.get(field.key);
      if (first) common.set(field.key, { ...first, required: first.required || field.required });
      else firstOccurrences.set(field.key, field);
    }
  }
  for (const field of transferPaperworkSharedFields) {
    if (sharedKeys.has(field.key)) common.set(field.key, field);
  }
  return common;
};

const paperworkActionSuccess: Record<TransferPaperworkAction['type'], string> = {
  review: 'Revisión registrada.',
  reopen: 'Documento reabierto para revisión.',
  send: 'Envío registrado.',
};

export function TransferPaperworkDialog({
  patientName,
  hospitalLabel,
  documents,
  sourceValues,
  assessments,
  initialValues,
  initialDraft,
  packId,
  policy,
  policyStatus = 'ready',
  egressConfirmed = false,
  onSave,
  onAction,
  saveLabel = 'Guardar borrador',
  saveSuccessMessage = 'Borrador guardado en el traslado.',
  onClose,
}: TransferPaperworkDialogProps) {
  const prefix = useId();
  const [activeDocumentId, setActiveDocumentId] = useState(documents[0]?.id);
  const [values, setValues] = useState(initialValues);
  const [savedValues, setSavedValues] = useState(initialValues);
  const [actionDraft, setActionDraft] = useState<TransferPaperworkDraft>();
  const [invalidDocumentId, setInvalidDocumentId] = useState<string>();
  const [busy, setBusy] = useState<'save' | 'download' | TransferPaperworkAction['type'] | null>(
    null
  );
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
  const configurations = new Map(
    policy && packId
      ? documents.map(document => [
          document.id,
          getTransferPaperworkDocumentConfiguration(policy, packId, document),
        ])
      : []
  );
  const policyReady = policyStatus === 'ready';
  const commonFields = getCommonFields(documents, configurations, reviewedValues);
  const activeDocument =
    documents.find(document => document.id === activeDocumentId) ?? documents[0];
  const activeConfiguration = activeDocument && configurations.get(activeDocument.id);
  const workflowDraft =
    actionDraft && (!initialDraft || actionDraft.updatedAt >= initialDraft.updatedAt)
      ? actionDraft
      : initialDraft;
  const documentStatuses = new Map(
    documents.map(document => [
      document.id,
      getTransferPaperworkDocumentStatus(
        document,
        values,
        sourceValues,
        workflowDraft,
        configurations.get(document.id)
      ),
    ])
  );
  const activeStatus = activeDocument && documentStatuses.get(activeDocument.id);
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
    if (!policyReady || !onSave || pending.current) return;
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

  const identifyMissingFields = (document: TransferPaperworkDocument): boolean => {
    const missing = missingPaperworkFields(
      document,
      reviewedValues,
      configurations.get(document.id)
    );
    if (!missing.length) return false;

    setInvalidDocumentId(document.id);
    setError(`Completa los campos requeridos: ${missing.map(field => field.label).join(', ')}.`);
    const firstEditable = onSave && missing.find(field => !isImported(field.key));
    const target = firstEditable && form.current?.elements.namedItem(firstEditable.key);
    if (target instanceof HTMLElement) {
      const details = target.closest('details');
      if (details) details.open = true;
      target.focus();
    } else alert.current?.focus();
    return true;
  };

  const updateDocumentStatus = async (
    document: TransferPaperworkDocument,
    type: TransferPaperworkAction['type']
  ) => {
    if (!policyReady || !onAction || pending.current) return;
    setError('');
    setStatus('');
    if (type === 'review' && identifyMissingFields(document)) return;

    pending.current = true;
    setBusy(type);
    try {
      if (type === 'review') {
        resolveTransferPaperworkTemplateValues(
          document,
          reviewedValues,
          configurations.get(document.id)
        );
      }
      const nextDraft = await onAction({ ...values }, { type, documentId: document.id });
      if (!nextDraft) {
        setError('No se pudo registrar el cambio. Los datos siguen abiertos para reintentar.');
        return;
      }
      setActionDraft(nextDraft);
      setValues(nextDraft.values);
      setSavedValues(nextDraft.values);
      setConfirmClose(false);
      setStatus(paperworkActionSuccess[type]);
    } catch (error) {
      setError(
        error instanceof TransferPaperworkDownloadError
          ? error.message
          : 'No se pudo registrar el cambio. Los datos siguen abiertos para reintentar.'
      );
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };

  const download = async (document: TransferPaperworkDocument) => {
    if (!policyReady || pending.current) return;
    setError('');
    setStatus('');
    if (identifyMissingFields(document)) return;

    pending.current = true;
    setBusy('download');
    setInvalidDocumentId(undefined);
    try {
      const { downloadTransferPaperworkDocument } =
        await import('@/features/census/services/transfer-paperwork/download');
      const configuration = configurations.get(document.id);
      const result = Object.fromEntries(
        document.fields.map(field => [
          field.key,
          getTransferPaperworkConfiguredFieldValue(field, reviewedValues, configuration),
        ])
      );
      if (configuration && Object.keys(configuration).length) {
        await downloadTransferPaperworkDocument(document, result, configuration);
      } else {
        await downloadTransferPaperworkDocument(document, result);
      }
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

  const renderField = (field: TransferPaperworkField, locked = false) => {
    const rawValue = reviewedValues[field.key] ?? '';
    const effectiveValue = getTransferPaperworkConfiguredFieldValue(field, reviewedValues);
    const isReadOnly = !onSave || locked || isImported(field.key);
    return (
      <PaperworkInput
        key={field.key}
        field={field}
        id={inputId(field.key)}
        imported={isImported(field.key)}
        value={isReadOnly ? effectiveValue : rawValue}
        fallbackValue={!isReadOnly && effectiveValue !== rawValue ? effectiveValue : undefined}
        readOnly={isReadOnly}
        invalid={
          invalidDocumentId === activeDocument?.id &&
          !effectiveValue.trim() &&
          Boolean(activeDocument?.fields.some(item => item.key === field.key && item.required))
        }
        onChange={value => updateValue(field.key, value)}
      />
    );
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

      {policyReady && (
        <TransferPaperworkMilestones
          statuses={[...documentStatuses.values()]}
          egressConfirmed={egressConfirmed}
        />
      )}

      <form
        ref={form}
        method="post"
        noValidate
        aria-labelledby={`${prefix}-patient`}
        onSubmit={event => void save(event)}
        className="space-y-5"
      >
        {!policyReady ? (
          <p
            role={policyStatus === 'error' ? 'alert' : 'status'}
            className="text-sm text-slate-700"
          >
            {policyStatus === 'error'
              ? 'No se pudo verificar la configuración de los formularios. Vuelve a abrir el traslado para reintentar.'
              : 'Cargando configuración de los formularios…'}
          </p>
        ) : activeDocument ? (
          <>
            {commonFields.size > 0 && (
              <fieldset
                disabled={busy !== null}
                className="space-y-3 rounded-lg border border-slate-200 p-3"
              >
                <legend className="px-1 text-sm font-semibold text-slate-900">Datos comunes</legend>
                <p className="text-sm text-slate-600">
                  Los formularios reutilizan estos datos. Si cambia un dato utilizado, el documento
                  correspondiente queda pendiente de revisión.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {[...commonFields.values()].map(field => renderField(field))}
                </div>
              </fieldset>
            )}
            <TransferPaperworkChecklist
              prefix={prefix}
              documents={documents}
              values={reviewedValues}
              configurations={configurations}
              statuses={documentStatuses}
              activeDocumentId={activeDocument.id}
              disabled={busy !== null}
              onSelect={documentId => {
                setActiveDocumentId(documentId);
                setError('');
                setStatus('');
              }}
            />

            <fieldset
              disabled={busy !== null}
              className="space-y-3 rounded-lg border border-slate-200 p-3"
            >
              <legend className="px-1 text-sm font-semibold text-slate-900">
                Datos de {activeDocument.label}
              </legend>
              <p className="text-sm text-slate-600">
                Las respuestas por aclarar quedan en blanco en el archivo.
              </p>
              {activeDocument.note && (
                <p className="text-sm text-slate-700">{activeDocument.note}</p>
              )}
              <TransferPaperworkFieldGroups
                fields={activeDocument.fields.filter(
                  field =>
                    !commonFields.has(field.key) &&
                    !activeConfiguration?.[field.key] &&
                    isTransferPaperworkFieldApplicable(field, reviewedValues, activeConfiguration)
                )}
                renderField={field =>
                  renderField(field, (activeStatus?.state ?? 'pending-review') !== 'pending-review')
                }
              />
              <TransferPaperworkConfiguredValues
                document={activeDocument}
                configuration={activeConfiguration}
              />
              {activeStatus && (
                <TransferPaperworkDocumentActions
                  status={activeStatus}
                  sendDescriptionId={`${prefix}-manual-send`}
                  format={activeDocument.format}
                  downloading={busy === 'download'}
                  onStatusChange={
                    onAction ? type => void updateDocumentStatus(activeDocument, type) : undefined
                  }
                  onDownload={() => void download(activeDocument)}
                />
              )}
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
            readOnly={!onSave || !policyReady}
            invalid={false}
            onChange={value => updateValue('assessmentNote', value)}
          />
        </fieldset>

        <p ref={alert} role="alert" tabIndex={-1} className="text-sm font-medium text-red-700">
          {error}
        </p>
        <p role="status" className="text-sm text-slate-700">
          {status || (hasChanges ? 'Cambios pendientes de guardar.' : '')}
        </p>
        {confirmClose && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            <p role="alert">
              Hay cambios sin guardar. Puedes volver al borrador o cerrar y descartarlos.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className={paperworkSecondaryButtonClass}
                onClick={() => setConfirmClose(false)}
                disabled={busy !== null}
              >
                Volver al borrador
              </button>
              <button
                type="button"
                className={paperworkSecondaryButtonClass}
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
            className={paperworkSecondaryButtonClass}
          >
            Cerrar
          </button>
          {onSave && (
            <button
              type="submit"
              disabled={busy !== null || !policyReady}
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
