import type { ReactNode } from 'react';
import type { TransferPaperworkField } from '@/features/census/services/transfer-paperwork/catalog';

export function TransferPaperworkFieldGroups({
  fields,
  renderField,
}: {
  fields: readonly TransferPaperworkField[];
  renderField: (field: TransferPaperworkField) => ReactNode;
}) {
  const groups = new Map<string, TransferPaperworkField[]>();
  for (const field of fields) {
    const label = field.section ?? '';
    groups.set(label, [...(groups.get(label) ?? []), field]);
  }
  return (
    <div className="space-y-3">
      {[...groups].map(([label, items]) =>
        label ? (
          <details
            key={label}
            open={label === 'Identificación' || label === 'Cama solicitada'}
            className="rounded-md border border-slate-200 px-3 py-2"
          >
            <summary className="min-h-10 cursor-pointer py-2 text-sm font-semibold text-slate-800">
              {label}
            </summary>
            <fieldset className="grid gap-3 py-2 sm:grid-cols-2">
              <legend className="sr-only">{label}</legend>
              {items.map(renderField)}
            </fieldset>
          </details>
        ) : (
          <div key="ungrouped" className="grid gap-3 sm:grid-cols-2">
            {items.map(renderField)}
          </div>
        )
      )}
    </div>
  );
}

const fieldClass =
  'min-h-10 w-full rounded-md border border-slate-400 bg-white px-2.5 py-2 text-base text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 read-only:bg-slate-50 aria-invalid:border-red-700';

interface PaperworkInputProps {
  field: TransferPaperworkField;
  id: string;
  value: string;
  fallbackValue?: string;
  imported: boolean;
  readOnly: boolean;
  invalid: boolean;
  onChange: (value: string) => void;
}

export function PaperworkInput({
  field,
  id,
  value,
  fallbackValue,
  imported,
  readOnly,
  invalid,
  onChange,
}: PaperworkInputProps) {
  let help: string | undefined;
  if (imported) help = value.trim() ? 'Dato del traslado' : 'Dato pendiente en el traslado';
  else if (fallbackValue) help = `Dato común: ${fallbackValue}.`;
  help = [help, field.help].filter(Boolean).join(' ') || undefined;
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
          <option value="">Por aclarar</option>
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
