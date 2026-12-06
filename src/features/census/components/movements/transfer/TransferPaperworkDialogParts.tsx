import type { RefObject } from 'react';
import { Save } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import type { TransferPaperworkAction } from '../../../controllers/transferPaperworkController';
import type { TransferPaperworkField } from '../../../services/transfer-paperwork/catalog';
import {
  getTransferPaperworkConfiguredFieldValue,
  isTransferPaperworkFieldApplicable,
} from '../../../services/transfer-paperwork/configuration';
import {
  type describePaperworkDocument,
  TransferPaperworkDocumentActions,
  TransferPaperworkMilestones,
} from './TransferPaperworkWorkflow';
import { PaperworkInput } from './TransferPaperworkInput';
import {
  groupSubsections,
  isContactSection,
  type PaperworkSection,
} from './transferPaperworkPages';

type DocumentView = ReturnType<typeof describePaperworkDocument>;

export function TransferPaperworkContextHeader({
  patientName,
  identityMeta,
  hospitalLabel,
  assessments,
  ready,
  items,
  egressConfirmed,
}: {
  patientName: string;
  identityMeta: string;
  hospitalLabel: string;
  assessments: readonly { label: string; value: string }[];
  ready: boolean;
  items: readonly DocumentView[];
  egressConfirmed: boolean;
}) {
  return (
    <div className="transfer-paperwork-context">
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <p className="break-words text-sm font-bold text-slate-900">{patientName}</p>
          {identityMeta && <span className="text-xs text-slate-500">{identityMeta}</span>}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <p className="text-xs font-medium text-slate-600">
            {hospitalLabel || 'Centro de destino pendiente'}
          </p>
          {assessments.length > 0 && (
            <dl
              aria-label="Evaluaciones del episodio"
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]"
            >
              {assessments.map(item => (
                <div
                  key={item.label}
                  className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5"
                >
                  <dt className="text-slate-500">{item.label}:</dt>
                  <dd className="font-semibold text-slate-800">{item.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
      {ready && <TransferPaperworkMilestones items={items} egressConfirmed={egressConfirmed} />}
    </div>
  );
}

export function TransferPaperworkFieldInput({
  field,
  isEpisodeField = false,
  prefix,
  items,
  active,
  data,
  values,
  canEdit,
  invalidDoc,
  onFieldChange,
}: {
  field: TransferPaperworkField;
  isEpisodeField?: boolean;
  prefix: string;
  items: readonly DocumentView[];
  active: DocumentView | undefined;
  data: Readonly<Record<string, string>>;
  values: Readonly<Record<string, string>>;
  canEdit: boolean;
  invalidDoc: string | undefined;
  onFieldChange: (field: TransferPaperworkField, nextValue: string) => void;
}) {
  const shared =
    !isEpisodeField &&
    items.some(({ document, configuration }) =>
      document.fields.some(
        other =>
          (other.sharedKey === field.key ||
            (document.id !== active?.document.id && other.key === field.key)) &&
          !configuration?.[other.key] &&
          isTransferPaperworkFieldApplicable(other, data, configuration)
      )
    );
  const locked = !isEpisodeField && active && active.status.state !== 'pending-review' && !shared;
  const readOnly = !canEdit || !!locked;
  const effective = getTransferPaperworkConfiguredFieldValue(field, data, active?.configuration);
  const ownOverride = Object.hasOwn(values, field.key);
  const editableValue =
    field.sharedKey && !ownOverride ? (values[field.sharedKey] ?? '') : (values[field.key] ?? '');

  return (
    <PaperworkInput
      field={field}
      id={prefix + '-' + field.key}
      value={readOnly ? effective : editableValue}
      readOnly={readOnly}
      invalid={
        !isEpisodeField &&
        !!active &&
        invalidDoc === active.document.id &&
        active.missing.some(item => item.key === field.key)
      }
      onChange={nextValue => onFieldChange(field, nextValue)}
    />
  );
}

export function TransferPaperworkSectionBlock({
  section,
  showHeading,
  renderField,
}: {
  section: PaperworkSection;
  showHeading: boolean;
  renderField: (field: TransferPaperworkField) => React.ReactNode;
}) {
  const hasSubsections = section.fields.some(field => Boolean(field.subsection));
  if (hasSubsections) {
    const subgroups = groupSubsections(section.fields);
    return (
      <section className="space-y-1.5">
        {showHeading && (
          <h4 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            {section.label}
          </h4>
        )}
        <div className="space-y-1.5">
          {subgroups.map(subgroup => (
            <div
              key={subgroup.label || section.id}
              className="rounded-md border border-slate-200/80 bg-slate-50/40 p-2"
            >
              {subgroup.label && (
                <p className="mb-1.5 text-xs font-semibold text-slate-800">{subgroup.label}</p>
              )}
              <div className="grid gap-x-2.5 gap-y-1.5 sm:grid-cols-2">
                {subgroup.fields.map(field => renderField(field))}
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  const contactsGrid = isContactSection(section);
  return (
    <section className="space-y-1.5">
      {showHeading && (
        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
          {section.label}
        </h4>
      )}
      <div
        className={
          contactsGrid
            ? 'grid gap-x-2.5 gap-y-1.5 sm:grid-cols-3'
            : 'grid gap-x-3 gap-y-1.5 sm:grid-cols-2'
        }
      >
        {section.fields.map(field => renderField(field))}
      </div>
    </section>
  );
}

export function TransferPaperworkFooter({
  alertRef,
  error,
  message,
  dirty,
  confirmClose,
  onKeepEditing,
  onDiscardClose,
  busy,
  ready,
  active,
  onDownload,
  onStatusChange,
  hasSave,
  saveLabel,
}: {
  alertRef: RefObject<HTMLParagraphElement | null>;
  error: string;
  message: string;
  dirty: boolean;
  confirmClose: boolean;
  onKeepEditing: () => void;
  onDiscardClose: () => void;
  busy: string | null;
  ready: boolean;
  active: DocumentView | undefined;
  onDownload: () => void;
  onStatusChange?: (type: TransferPaperworkAction['type']) => void;
  hasSave: boolean;
  saveLabel: string;
}) {
  return (
    <div className="transfer-paperwork-footer">
      <p
        ref={alertRef}
        role="alert"
        tabIndex={-1}
        className="text-xs font-medium text-red-700 empty:hidden"
      >
        {error}
      </p>
      <p role="status" className="text-xs text-slate-700 empty:hidden">
        {message || (dirty ? 'Cambios pendientes de guardar.' : '')}
      </p>
      {confirmClose ? (
        <div className="rounded-lg bg-amber-50 p-2 text-xs text-amber-950">
          <p role="alert">Hay cambios sin guardar. ¿Quieres conservar el borrador abierto?</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonClassName('outline', 'sm')}
              onClick={onKeepEditing}
            >
              Volver al borrador
            </button>
            <button
              type="button"
              className={buttonClassName('outline', 'sm')}
              onClick={onDiscardClose}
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
              onDownload={onDownload}
              onStatusChange={onStatusChange}
            />
          )}
          {hasSave && (
            <button
              type="submit"
              disabled={!ready}
              className={buttonClassName('primary', 'sm', 'sm:ml-auto')}
            >
              <Save size={14} aria-hidden="true" />
              {busy === 'save' ? 'Guardando…' : saveLabel}
            </button>
          )}
        </fieldset>
      )}
      {ready && active?.status.state === 'reviewed' && onStatusChange && !confirmClose && (
        <p className="text-[11px] text-slate-500">
          Registra el envío después de entregar el documento por el canal del hospital.
        </p>
      )}
    </div>
  );
}
