import { Check, CheckCheck, Download, FileText, RotateCcw, Send } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import type {
  getTransferPaperworkDocumentStatus,
  TransferPaperworkAction,
} from '../../../controllers/transferPaperworkController';
import {
  isTransferPaperworkYesNo,
  type TransferPaperworkDocument,
} from '../../../services/transfer-paperwork/catalog';
import {
  getTransferPaperworkConfiguredFieldValue,
  isTransferPaperworkFieldApplicable,
  type TransferPaperworkDocumentConfiguration,
} from '../../../services/transfer-paperwork/configuration';
import { formatClinicalClock, formatClinicalDayMonthYear } from '@/utils/clinicalTimeFormat';

type DocumentStatus = ReturnType<typeof getTransferPaperworkDocumentStatus>;

export function describePaperworkDocument(
  document: TransferPaperworkDocument,
  values: Readonly<Record<string, string>>,
  configuration: TransferPaperworkDocumentConfiguration | undefined,
  status: DocumentStatus
) {
  const unanswered = document.fields.filter(
    field =>
      isTransferPaperworkFieldApplicable(field, values, configuration) &&
      !configuration?.[field.key] &&
      !getTransferPaperworkConfiguredFieldValue(field, values, configuration).trim()
  );
  return {
    document,
    status,
    configuration,
    missing: unanswered.filter(field => field.required),
    unclear: unanswered.filter(isTransferPaperworkYesNo).length,
  };
}
type DocumentView = ReturnType<typeof describePaperworkDocument>;

const stateLabels: Record<DocumentStatus['state'], string> = {
  'pending-review': 'Pendiente de revisión',
  reviewed: 'Revisado',
  sent: 'Enviado',
};

function documentSummary({ status, missing, unclear }: DocumentView) {
  const state = stateLabels[status.state];
  if (missing.length)
    return (
      state +
      (missing.length === 1
        ? ' · Falta 1 dato obligatorio'
        : ` · Faltan ${missing.length} datos obligatorios`)
    );
  return unclear ? `${state} · ${unclear} por aclarar` : state;
}

export function TransferPaperworkMilestones({
  items,
  egressConfirmed,
}: {
  items: readonly DocumentView[];
  egressConfirmed: boolean;
}) {
  const count = (n: number) => (items.length ? `${n} de ${items.length}` : 'Sin formularios');
  const milestones = [
    [
      'Documentación revisada',
      count(items.filter(item => item.status.state !== 'pending-review').length),
    ],
    ['Envío registrado', count(items.filter(item => item.status.state === 'sent').length)],
    ['Egreso confirmado', egressConfirmed ? 'Sí' : 'Por confirmar'],
  ];
  return (
    <dl
      aria-label="Estado del traslado"
      className="grid grid-cols-3 divide-x divide-slate-200 text-xs"
    >
      {milestones.map(([label, value]) => (
        <div key={label} className="px-2.5 first:pl-0 last:pr-0 sm:px-4">
          <dt className="leading-tight text-slate-600">{label}</dt>
          <dd className="mt-0.5 font-semibold text-slate-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TransferPaperworkChecklist({
  items,
  selected,
  onSelect,
  disabled,
  prefix,
}: {
  items: readonly DocumentView[];
  selected: string;
  onSelect: (id: string) => void;
  disabled: boolean;
  prefix: string;
}) {
  const selectedItem = items.find(item => item.document.id === selected);
  return (
    <fieldset
      disabled={disabled}
      className="min-w-0 border-b border-slate-200 bg-slate-50/80 px-3 py-2 sm:border-b-0 sm:border-r sm:px-3 sm:py-4"
    >
      <legend className="sr-only">Selecciona un documento</legend>
      <label className="grid gap-1 text-xs font-semibold text-slate-600 sm:hidden">
        Documento de traslado
        <select
          aria-label="Documento de traslado"
          aria-describedby={prefix + '-mobile-status'}
          name="paperwork-document"
          className="h-10 min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900"
          value={selected}
          onChange={e => onSelect(e.target.value)}
        >
          {items.map(({ document }) => (
            <option value={document.id} key={document.id}>
              {document.label}
            </option>
          ))}
        </select>
      </label>
      {selectedItem && (
        <p id={prefix + '-mobile-status'} className="mt-1 text-xs text-slate-600 sm:hidden">
          {documentSummary(selectedItem)}
        </p>
      )}
      <div className="hidden sm:block">
        <h4 className="mb-2.5 px-2 text-xs font-semibold text-slate-600">
          Documentos del traslado
        </h4>
        <div className="space-y-1.5">
          {items.map(item => {
            const { document, status } = item;
            const id = prefix + '-doc-' + document.id;
            const Icon =
              status.state === 'sent' ? CheckCheck : status.state === 'reviewed' ? Check : FileText;
            return (
              <div key={id} className="relative">
                <input
                  id={id}
                  type="radio"
                  name={prefix + '-document'}
                  value={document.id}
                  checked={document.id === selected}
                  onChange={() => onSelect(document.id)}
                  aria-describedby={id + '-status'}
                  aria-label={document.label}
                  className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                />
                <label
                  htmlFor={id}
                  className="flex min-h-14 cursor-pointer items-start gap-2 rounded-lg border border-transparent px-2.5 py-2 text-slate-700 hover:bg-white peer-checked:border-blue-200 peer-checked:bg-blue-50 peer-checked:text-blue-900 peer-focus-visible:outline-2 peer-focus-visible:outline-blue-600"
                >
                  <Icon size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold leading-tight">
                      {document.label}
                    </span>
                    <span
                      id={id + '-status'}
                      className="mt-1 block text-xs font-normal leading-snug text-slate-600"
                    >
                      {documentSummary(item)}
                    </span>
                  </span>
                </label>
              </div>
            );
          })}
        </div>
      </div>
    </fieldset>
  );
}

export function TransferPaperworkConfiguredValues({
  document,
  configuration,
}: {
  document: TransferPaperworkDocument;
  configuration?: TransferPaperworkDocumentConfiguration;
}) {
  const fixed = document.fields.flatMap(field => {
    const rule = configuration?.[field.key];
    return rule?.mode === 'fixed'
      ? [{ key: field.key, label: field.label, value: rule.value }]
      : [];
  });
  if (!fixed.length) return null;
  return (
    <details className="text-xs text-slate-600">
      <summary className="cursor-pointer py-1.5 font-medium">
        Valores fijos del formulario ({fixed.length})
      </summary>
      <dl className="grid gap-2 py-2 sm:grid-cols-2">
        {fixed.map(field => (
          <div key={field.key} className="min-w-0 break-words">
            <dt>{field.label}</dt>
            <dd className="font-semibold text-slate-800">{field.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

const formatTime = (value: string) => {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? `${formatClinicalDayMonthYear(timestamp)} · ${formatClinicalClock(timestamp)}`
    : '';
};

export function TransferPaperworkHistory({ status }: { status: DocumentStatus }) {
  if (!status.lastSentAt && !status.reviewedAt) return null;
  return (
    <details className="text-xs text-slate-600">
      <summary className="cursor-pointer py-1.5 font-medium">Historial del documento</summary>
      {status.reviewedAt && (
        <p>
          Revisado el <time dateTime={status.reviewedAt}>{formatTime(status.reviewedAt)}</time>
        </p>
      )}
      {status.lastSentAt && (
        <p>
          Último envío registrado el{' '}
          <time dateTime={status.lastSentAt}>{formatTime(status.lastSentAt)}</time>
        </p>
      )}
    </details>
  );
}

export function TransferPaperworkDocumentActions({
  view,
  downloading,
  onDownload,
  onStatusChange,
}: {
  view: DocumentView;
  downloading: boolean;
  onDownload: () => void;
  onStatusChange?: (type: TransferPaperworkAction['type']) => void;
}) {
  const { document, status } = view;
  const reviewing = status.state === 'pending-review';
  return (
    <>
      <button type="button" className={buttonClassName('outline', 'sm')} onClick={onDownload}>
        <Download size={15} aria-hidden="true" />
        {downloading ? 'Preparando…' : `Descargar ${document.format.toUpperCase()}`}
      </button>
      {onStatusChange && (
        <>
          <button
            type="button"
            className={buttonClassName('outline', 'sm')}
            onClick={() => onStatusChange(reviewing ? 'review' : 'reopen')}
          >
            {reviewing ? (
              <Check size={15} aria-hidden="true" />
            ) : (
              <RotateCcw size={15} aria-hidden="true" />
            )}
            {reviewing ? 'Marcar como revisado' : 'Reabrir documento'}
          </button>
          {status.state === 'reviewed' && (
            <button
              type="button"
              className={buttonClassName('outline', 'sm')}
              title="Registrar la entrega realizada por el canal del hospital"
              onClick={() => onStatusChange('send')}
            >
              <Send size={14} aria-hidden="true" />
              Registrar envío
            </button>
          )}
        </>
      )}
    </>
  );
}
