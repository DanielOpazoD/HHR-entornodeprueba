import { Download } from 'lucide-react';

import type {
  getTransferPaperworkDocumentStatus,
  TransferPaperworkAction,
} from '@/features/census/controllers/transferPaperworkController';
import {
  isTransferPaperworkYesNo,
  type TransferPaperworkDocument,
} from '@/features/census/services/transfer-paperwork/catalog';
import {
  getTransferPaperworkConfiguredFieldValue,
  isTransferPaperworkFieldApplicable,
  type TransferPaperworkDocumentConfiguration,
} from '@/features/census/services/transfer-paperwork/configuration';
import { formatClinicalClock, formatClinicalDayMonthYear } from '@/utils/clinicalTimeFormat';

export const paperworkSecondaryButtonClass =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60';

type DocumentStatus = ReturnType<typeof getTransferPaperworkDocumentStatus>;

export const missingPaperworkFields = (
  document: TransferPaperworkDocument,
  values: Readonly<Record<string, string>>,
  configuration?: TransferPaperworkDocumentConfiguration
) =>
  document.fields.filter(
    field =>
      field.required &&
      !getTransferPaperworkConfiguredFieldValue(field, values, configuration).trim()
  );

export function TransferPaperworkConfiguredValues({
  document,
  configuration,
}: {
  document: TransferPaperworkDocument;
  configuration?: TransferPaperworkDocumentConfiguration;
}) {
  const fixed = document.fields.flatMap(field => {
    const rule = configuration?.[field.key];
    return rule?.mode === 'fixed' ? [{ ...field, value: rule.value }] : [];
  });
  if (!fixed.length) return null;
  return (
    <details className="rounded-md border border-slate-200 px-3 py-2 text-sm text-slate-700">
      <summary className="cursor-pointer font-medium">
        Valores fijos del formulario ({fixed.length})
      </summary>
      <dl className="mt-2 space-y-1">
        {fixed.map(({ key, label, value }) => (
          <div key={key} className="grid gap-0.5 break-words sm:grid-cols-2">
            <dt>{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

const stateLabels: Record<DocumentStatus['state'], string> = {
  'pending-review': 'Pendiente de revisión',
  reviewed: 'Revisado',
  sent: 'Enviado',
};

const formatWorkflowTime = (value: string): string => {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? `${formatClinicalDayMonthYear(timestamp)} · ${formatClinicalClock(timestamp)}`
    : '';
};

interface TransferPaperworkMilestonesProps {
  statuses: readonly DocumentStatus[];
  egressConfirmed: boolean;
}

export function TransferPaperworkMilestones({
  statuses,
  egressConfirmed,
}: TransferPaperworkMilestonesProps) {
  const reviewedCount = statuses.filter(({ state }) => state !== 'pending-review').length;
  const sentCount = statuses.filter(({ state }) => state === 'sent').length;
  const countLabel = (count: number) =>
    statuses.length ? `${count} de ${statuses.length}` : 'Sin formularios';

  return (
    <dl
      aria-label="Estado del traslado"
      className="grid gap-2 rounded-lg border border-slate-200 px-3 py-3 text-sm sm:grid-cols-3"
    >
      <div>
        <dt className="font-medium text-slate-700">Documentación revisada</dt>
        <dd className="font-semibold text-slate-900">{countLabel(reviewedCount)}</dd>
      </div>
      <div>
        <dt className="font-medium text-slate-700">Envío registrado</dt>
        <dd className="font-semibold text-slate-900">{countLabel(sentCount)}</dd>
      </div>
      <div>
        <dt className="font-medium text-slate-700">Egreso confirmado</dt>
        <dd className="font-semibold text-slate-900">{egressConfirmed ? 'Sí' : 'Por confirmar'}</dd>
      </div>
    </dl>
  );
}

interface TransferPaperworkChecklistProps {
  prefix: string;
  documents: readonly TransferPaperworkDocument[];
  values: Readonly<Record<string, string>>;
  statuses: ReadonlyMap<string, DocumentStatus>;
  configurations?: ReadonlyMap<string, TransferPaperworkDocumentConfiguration>;
  activeDocumentId: string;
  disabled: boolean;
  onSelect: (documentId: string) => void;
}

export function TransferPaperworkChecklist({
  prefix,
  documents,
  values,
  statuses,
  configurations,
  activeDocumentId,
  disabled,
  onSelect,
}: TransferPaperworkChecklistProps) {
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="mb-1 text-sm font-semibold text-slate-900">Selecciona un documento</legend>
      {documents.map(document => {
        const configuration = configurations?.get(document.id);
        const missingCount = missingPaperworkFields(document, values, configuration).length;
        const unclearCount = document.fields.filter(
          field =>
            !configuration?.[field.key] &&
            isTransferPaperworkFieldApplicable(field, values, configuration) &&
            isTransferPaperworkYesNo(field) &&
            !getTransferPaperworkConfiguredFieldValue(field, values, configuration).trim()
        ).length;
        const stateLabel = stateLabels[statuses.get(document.id)?.state ?? 'pending-review'];
        const optionId = `${prefix}-document-${document.id}`;
        const readinessId = `${optionId}-readiness`;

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
              checked={activeDocumentId === document.id}
              onChange={() => onSelect(document.id)}
              aria-describedby={readinessId}
              className="size-4 accent-blue-700"
            />
            <label
              htmlFor={optionId}
              className="flex min-h-10 flex-1 cursor-pointer flex-wrap items-center gap-x-1 py-2 text-sm font-medium text-slate-800"
            >
              {document.label}{' '}
              <span className="text-xs text-slate-600">({document.format.toUpperCase()})</span>
            </label>
            <span id={readinessId} className="text-right text-xs text-slate-600">
              <span className="block font-semibold text-slate-800">{stateLabel}</span>
              {missingCount > 0 && (
                <span className="block">
                  {missingCount === 1
                    ? '1 campo requerido pendiente'
                    : `${missingCount} campos requeridos pendientes`}
                </span>
              )}
              {unclearCount > 0 && <span className="block">{unclearCount} por aclarar</span>}
            </span>
          </div>
        );
      })}
    </fieldset>
  );
}

interface TransferPaperworkDocumentActionsProps {
  sendDescriptionId: string;
  status: DocumentStatus;
  format: TransferPaperworkDocument['format'];
  downloading: boolean;
  onStatusChange?: (type: TransferPaperworkAction['type']) => void;
  onDownload: () => void;
}

export function TransferPaperworkDocumentActions({
  sendDescriptionId,
  status,
  format,
  downloading,
  onStatusChange,
  onDownload,
}: TransferPaperworkDocumentActionsProps) {
  const reviewAction = status.state === 'pending-review' ? 'review' : 'reopen';
  const canRegisterSend = onStatusChange && status.state === 'reviewed';

  return (
    <>
      {status.reviewedAt && (
        <p className="text-sm text-slate-700">
          Revisado el{' '}
          <time dateTime={status.reviewedAt}>{formatWorkflowTime(status.reviewedAt)}</time>
        </p>
      )}
      {status.lastSentAt && (
        <p className="text-sm text-slate-700">
          Último envío registrado el{' '}
          <time dateTime={status.lastSentAt}>{formatWorkflowTime(status.lastSentAt)}</time>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={paperworkSecondaryButtonClass} onClick={onDownload}>
          <Download size={16} aria-hidden="true" />
          {downloading ? 'Preparando archivo…' : `Descargar ${format.toUpperCase()}`}
        </button>
        {onStatusChange && (
          <button
            type="button"
            className={paperworkSecondaryButtonClass}
            onClick={() => onStatusChange(reviewAction)}
          >
            {reviewAction === 'review' ? 'Marcar como revisado' : 'Reabrir documento'}
          </button>
        )}
        {canRegisterSend && (
          <button
            type="button"
            className={paperworkSecondaryButtonClass}
            aria-describedby={sendDescriptionId}
            onClick={() => onStatusChange('send')}
          >
            Registrar envío
          </button>
        )}
      </div>
      {canRegisterSend && (
        <p id={sendDescriptionId} className="text-sm text-slate-600">
          Registra el envío después de entregar el documento por el canal del hospital.
        </p>
      )}
    </>
  );
}
