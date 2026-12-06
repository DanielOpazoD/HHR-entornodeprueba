import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Files, Save } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import {
  getTransferPaperworkDocumentStatus,
  type TransferPaperworkAction,
} from '../../../controllers/transferPaperworkController';
import {
  type TransferPaperworkDocument,
  type TransferPaperworkField,
} from '../../../services/transfer-paperwork/catalog';
import {
  getTransferPaperworkConfiguredFieldValue,
  getTransferPaperworkDocumentConfiguration,
  isTransferPaperworkFieldApplicable,
  type TransferPaperworkConfiguration,
} from '../../../services/transfer-paperwork/configuration';
import {
  resolveTransferPaperworkTemplateValues,
  TransferPaperworkDownloadError,
} from '../../../services/transfer-paperwork/templateValues';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import type { TransferPaperworkDraft } from '@/types/domain/movements';
import {
  describePaperworkDocument,
  TransferPaperworkChecklist,
  TransferPaperworkConfiguredValues,
  TransferPaperworkDocumentActions,
  TransferPaperworkHistory,
  TransferPaperworkMilestones,
} from './TransferPaperworkWorkflow';
import { PaperworkInput } from './TransferPaperworkInput';
import { PaperworkPageNavigation } from './PaperworkPageNavigation';
import { episodePage, getDocumentPages } from './transferPaperworkPages';
import './transferPaperwork.css';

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

const actionSuccess: Record<TransferPaperworkAction['type'], string> = {
  review: 'Revisión registrada.',
  reopen: 'Documento reabierto para revisión.',
  send: 'Envío registrado.',
};
type Operation = 'save' | 'download' | TransferPaperworkAction['type'];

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
  const [selectedDoc, setSelectedDoc] = useState(documents[0]?.id);
  const [pageId, setPageId] = useState('');
  const [values, setValues] = useState(initialValues);
  const [saved, setSaved] = useState(initialValues);
  const [actionDraft, setActionDraft] = useState<TransferPaperworkDraft>();
  const [invalidDoc, setInvalidDoc] = useState<string>();
  const [busy, setBusy] = useState<Operation | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const pending = useRef(false);
  const alert = useRef<HTMLParagraphElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const dirty = Object.keys({ ...saved, ...values }).some(
    key => (values[key] || '') !== (saved[key] || '')
  );
  const ready = policyStatus === 'ready';
  const data = { ...values, ...sourceValues };
  const latest =
    actionDraft && (!initialDraft || actionDraft.updatedAt >= initialDraft.updatedAt)
      ? actionDraft
      : initialDraft;
  const items = documents.map(document => {
    const configuration =
      policy && packId
        ? getTransferPaperworkDocumentConfiguration(policy, packId, document)
        : undefined;
    const status = getTransferPaperworkDocumentStatus(
      document,
      values,
      sourceValues,
      latest,
      configuration
    );
    return describePaperworkDocument(document, data, configuration, status);
  });
  const active = items.find(item => item.document.id === selectedDoc) ?? items[0];
  const pages = active
    ? getDocumentPages(active.document, sourceValues, data, active.configuration)
    : [episodePage];
  const page = pages.find(item => item.id === pageId) ?? pages[0] ?? episodePage;

  function clearFeedback() {
    setMessage('');
    setError('');
  }
  function close() {
    if (pending.current) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  }
  function markSaved(next: Readonly<Record<string, string>>) {
    setSaved(next);
    setConfirmClose(false);
  }
  async function run(
    kind: Operation,
    failure: string,
    operation: () => Promise<string | undefined>
  ) {
    if (!ready || pending.current) return;
    clearFeedback();
    pending.current = true;
    setBusy(kind);
    try {
      const result = await operation();
      if (result) setMessage(result);
      else setError(failure);
    } catch (cause) {
      setError(cause instanceof TransferPaperworkDownloadError ? cause.message : failure);
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }
  function save() {
    if (onSave)
      void run(
        'save',
        'No se pudo guardar el borrador. Los cambios siguen abiertos para reintentar.',
        async () => {
          if (!(await onSave({ ...values }))) return;
          markSaved(values);
          return saveSuccessMessage;
        }
      );
  }
  function canComplete() {
    if (!active || !ready || pending.current) return false;
    const first =
      active.missing.find(field => !Object.hasOwn(sourceValues, field.key)) ?? active.missing[0];
    if (!first) return true;
    const target = pages.find(item => item.fields.some(field => field.key === first.key));
    flushSync(() => {
      if (target) setPageId(target.id);
      setInvalidDoc(active.document.id);
      setMessage('');
      setError(
        `Completa los campos requeridos: ${active.missing.map(field => field.label).join(', ')}.`
      );
    });
    const input = form.current?.elements.namedItem(first.key);
    if (onSave && input instanceof HTMLElement && !Object.hasOwn(sourceValues, first.key))
      input.focus();
    else alert.current?.focus();
    return false;
  }
  function download() {
    if (!active || !canComplete()) return;
    const { document, configuration } = active;
    void run(
      'download',
      `No se pudo preparar ${document.label}. Intenta descargar el archivo de nuevo.`,
      async () => {
        const { downloadTransferPaperworkDocument } =
          await import('@/features/census/services/transfer-paperwork/download');
        const result = Object.fromEntries(
          document.fields.map(field => [
            field.key,
            getTransferPaperworkConfiguredFieldValue(field, data, configuration),
          ])
        );
        if (configuration && Object.keys(configuration).length)
          await downloadTransferPaperworkDocument(document, result, configuration);
        else await downloadTransferPaperworkDocument(document, result);
        return dirty
          ? 'Descarga iniciada. Guarda el borrador para conservar los cambios.'
          : 'Descarga iniciada.';
      }
    );
  }
  function record(type: TransferPaperworkAction['type']) {
    if (!active || !onAction || (type === 'review' && !canComplete())) return;
    void run(
      type,
      'No se pudo registrar el cambio. Los datos siguen abiertos para reintentar.',
      async () => {
        if (type === 'review')
          resolveTransferPaperworkTemplateValues(active.document, data, active.configuration);
        const next = await onAction({ ...values }, { type, documentId: active.document.id });
        if (!next) return;
        setActionDraft(next);
        setValues(next.values);
        markSaved(next.values);
        return actionSuccess[type];
      }
    );
  }
  function renderField(field: TransferPaperworkField) {
    const imported = Object.hasOwn(sourceValues, field.key);
    const shared = items.some(({ document, configuration }) =>
      document.fields.some(
        other =>
          (other.sharedKey === field.key ||
            (document.id !== active?.document.id && other.key === field.key)) &&
          !configuration?.[other.key] &&
          isTransferPaperworkFieldApplicable(other, data, configuration)
      )
    );
    const locked =
      active && active.status.state !== 'pending-review' && page !== episodePage && !shared;
    const readOnly = !onSave || imported || !!locked;
    const raw = data[field.key] ?? '';
    const effective = getTransferPaperworkConfiguredFieldValue(field, data, active?.configuration);
    return (
      <PaperworkInput
        key={field.key}
        field={field}
        id={prefix + '-' + field.key}
        imported={imported}
        value={readOnly ? effective : raw}
        fallbackValue={!readOnly && effective !== raw ? effective : undefined}
        readOnly={readOnly}
        invalid={
          !!active &&
          invalidDoc === active.document.id &&
          active.missing.some(item => item.key === field.key)
        }
        onChange={value => {
          setValues(previous => ({ ...previous, [field.key]: value }));
          setConfirmClose(false);
          clearFeedback();
        }}
      />
    );
  }

  return (
    <BaseModal
      isOpen
      onClose={close}
      closeOnBackdrop={false}
      title="Formularios de traslado"
      icon={<Files size={18} aria-hidden="true" />}
      size="5xl"
      headerIconColor="text-blue-700"
      backdropZIndex={LAYER_Z_INDEX.modal}
      dataTestId="transfer-paperwork-dialog"
      className="transfer-paperwork-dialog"
      bodyClassName="transfer-paperwork-body"
    >
      <form
        ref={form}
        method="post"
        noValidate
        aria-label="Preparación de formularios"
        onSubmit={event => {
          event.preventDefault();
          save();
        }}
      >
        <div className="transfer-paperwork-context">
          <div className="min-w-0">
            <p className="break-words text-sm font-bold text-slate-900">{patientName}</p>
            <p className="text-sm text-slate-600">
              {hospitalLabel || 'Centro de destino pendiente'}
            </p>
          </div>
          {ready && <TransferPaperworkMilestones items={items} egressConfirmed={egressConfirmed} />}
        </div>
        {ready ? (
          <div className="transfer-paperwork-workspace">
            {active && (
              <TransferPaperworkChecklist
                prefix={prefix}
                items={items}
                selected={active.document.id}
                disabled={!!busy}
                onSelect={id => {
                  setSelectedDoc(id);
                  setPageId('');
                  clearFeedback();
                }}
              />
            )}
            <fieldset disabled={!!busy} className="min-w-0 space-y-3 px-4 py-3 sm:px-5 sm:py-4">
              {active ? (
                <h3 className="hidden text-base font-bold text-slate-900 sm:block">
                  {active.document.label}
                </h3>
              ) : (
                <p className="text-sm text-slate-700">
                  Este centro aún no tiene plantillas de traslado configuradas.
                </p>
              )}
              {active && (
                <PaperworkPageNavigation
                  pages={pages}
                  current={page}
                  onSelect={item => setPageId(item.id)}
                />
              )}
              {page === episodePage &&
                (assessments.length ? (
                  <dl
                    aria-label="Evaluaciones del episodio"
                    className="grid grid-cols-2 gap-2 text-sm"
                  >
                    {assessments.map(item => (
                      <div key={item.label}>
                        <dt className="text-slate-600">{item.label}</dt>
                        <dd className="font-semibold text-slate-900">{item.value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="text-sm text-slate-600">
                    Sin escalas registradas para este episodio.
                  </p>
                ))}
              <div className={page === episodePage ? '' : 'grid gap-x-4 gap-y-3 sm:grid-cols-2'}>
                {page.fields.map(renderField)}
              </div>
              {active && (
                <div>
                  {active.document.note && (
                    <p className="mb-1 border-l-2 border-blue-200 pl-2 text-xs text-slate-600">
                      {active.document.note}
                    </p>
                  )}
                  <TransferPaperworkConfiguredValues
                    document={active.document}
                    configuration={active.configuration}
                  />
                  <TransferPaperworkHistory status={active.status} />
                </div>
              )}
            </fieldset>
          </div>
        ) : (
          <p
            role={policyStatus === 'error' ? 'alert' : 'status'}
            className="p-4 text-sm text-slate-700"
          >
            {policyStatus === 'error'
              ? 'No se pudo verificar la configuración de los formularios. Vuelve a abrir el traslado para reintentar.'
              : 'Cargando configuración de los formularios…'}
          </p>
        )}
        <div className="transfer-paperwork-footer">
          <p
            ref={alert}
            role="alert"
            tabIndex={-1}
            className="text-sm font-medium text-red-700 empty:hidden"
          >
            {error}
          </p>
          <p role="status" className="text-xs text-slate-700 empty:hidden">
            {message || (dirty ? 'Cambios pendientes de guardar.' : '')}
          </p>
          {confirmClose ? (
            <div className="rounded-lg bg-amber-50 p-2 text-sm text-amber-950">
              <p role="alert">Hay cambios sin guardar. ¿Quieres conservar el borrador abierto?</p>
              <div className="mt-1 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={buttonClassName('outline', 'sm')}
                  onClick={() => setConfirmClose(false)}
                >
                  Volver al borrador
                </button>
                <button
                  type="button"
                  className={buttonClassName('outline', 'sm')}
                  onClick={onClose}
                >
                  Descartar cambios
                </button>
              </div>
            </div>
          ) : (
            <fieldset disabled={!!busy} className="flex flex-wrap items-center gap-2">
              {ready && active && (
                <TransferPaperworkDocumentActions
                  view={active}
                  downloading={busy === 'download'}
                  onDownload={download}
                  onStatusChange={onAction ? record : undefined}
                />
              )}
              {onSave && (
                <button
                  type="submit"
                  disabled={!ready}
                  className={buttonClassName('primary', 'sm', 'sm:ml-auto')}
                >
                  <Save size={15} aria-hidden="true" />
                  {busy === 'save' ? 'Guardando…' : saveLabel}
                </button>
              )}
            </fieldset>
          )}
          {ready && active && !confirmClose && (
            <p className="text-xs text-slate-600">Para imprimir, abre el archivo descargado.</p>
          )}
          {ready && active?.status.state === 'reviewed' && onAction && !confirmClose && (
            <p className="text-xs text-slate-600">
              Registra el envío después de entregar el documento por el canal del hospital.
            </p>
          )}
        </div>
      </form>
    </BaseModal>
  );
}
