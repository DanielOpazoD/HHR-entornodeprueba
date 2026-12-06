import type { TransferPaperworkField } from '@/features/census/services/transfer-paperwork/catalog';

const fieldClass =
  'min-h-10 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-base sm:text-sm text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 read-only:bg-slate-50 aria-invalid:border-red-700';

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
          rows={2}
          readOnly={readOnly}
          maxLength={field.maxLength}
          onChange={event => onChange(event.target.value)}
        />
      ) : (
        <input
          {...controlProps}
          type="text"
          placeholder={readOnly && field.options && !value ? 'Por aclarar' : undefined}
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
