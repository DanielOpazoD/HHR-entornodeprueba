import type { KeyboardEvent } from 'react';
import {
  isTransferPaperworkYesNo,
  type TransferPaperworkField,
} from '@/features/census/services/transfer-paperwork/catalog';

const textFieldClass =
  'h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm sm:text-xs text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 read-only:bg-slate-50 read-only:text-slate-600 aria-invalid:border-red-600';

const textareaClass =
  'min-h-[3.25rem] w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm sm:text-xs text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 read-only:bg-slate-50 read-only:text-slate-600 aria-invalid:border-red-600';

interface PaperworkInputProps {
  field: TransferPaperworkField;
  id: string;
  value: string;
  readOnly: boolean;
  invalid: boolean;
  onChange: (value: string) => void;
}

function DotOptionButton({
  option,
  selected,
  readOnly,
  isNegative,
  onSelect,
  onKeyDown,
}: {
  option: string;
  selected: boolean;
  readOnly: boolean;
  isNegative: boolean;
  onSelect: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const activeColors = isNegative
    ? 'border-slate-500 bg-slate-100 text-slate-900 font-semibold'
    : 'border-blue-600 bg-blue-50 text-blue-900 font-semibold';
  const dotColors = selected
    ? isNegative
      ? 'border-slate-700 bg-slate-700'
      : 'border-blue-600 bg-blue-600'
    : 'border-slate-300 bg-white';

  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={readOnly}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 disabled:cursor-default disabled:opacity-75 ${
        selected
          ? activeColors
          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-full border-[1.5px] transition-colors ${dotColors}`}
      >
        {selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
      </span>
      <span>{option}</span>
    </button>
  );
}

export function PaperworkInput({
  field,
  id,
  value,
  readOnly,
  invalid,
  onChange,
}: PaperworkInputProps) {
  const help = field.help?.trim() || undefined;
  const labelId = `${id}-label`;

  if (field.options) {
    const options = field.options;
    const yesNo = isTransferPaperworkYesNo(field);
    const handleOptionKeyDown = (event: KeyboardEvent<HTMLButtonElement>, optionIndex: number) => {
      if (readOnly) return;
      if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
      const next = (optionIndex + delta + options.length) % options.length;
      const nextOption = options[next];
      if (nextOption) onChange(nextOption);
      const siblings =
        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
      siblings?.[next]?.focus();
    };

    const radioGroup = (
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={help ? `${id}-help` : undefined}
        aria-invalid={invalid || undefined}
        aria-required={field.required || undefined}
        data-field-key={field.key}
        className={
          yesNo ? 'flex shrink-0 items-center gap-1' : 'flex flex-wrap items-center gap-1.5'
        }
      >
        {options.map((option, optionIndex) => {
          const selected = value === option;
          return (
            <DotOptionButton
              key={option}
              option={option}
              selected={selected}
              readOnly={readOnly}
              isNegative={yesNo && option === 'No'}
              onSelect={() => {
                if (!readOnly) onChange(selected ? '' : option);
              }}
              onKeyDown={event => handleOptionKeyDown(event, optionIndex)}
            />
          );
        })}
      </div>
    );

    if (yesNo) {
      return (
        <div
          className={`flex flex-col justify-center rounded-md border px-2.5 py-1.5 ${
            invalid
              ? 'border-red-500 bg-red-50/40'
              : value
                ? 'border-slate-200 bg-slate-50/50'
                : 'border-slate-200/80 bg-white'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span id={labelId} className="text-xs font-medium leading-snug text-slate-800">
              {field.label}
              {field.required && <span className="text-slate-500"> *</span>}
            </span>
            {radioGroup}
          </div>
          {help && (
            <p id={`${id}-help`} className="mt-1 text-[11px] leading-tight text-slate-500">
              {help}
            </p>
          )}
        </div>
      );
    }

    return (
      <div className="space-y-1">
        <span id={labelId} className="block text-xs font-medium text-slate-700">
          {field.label}
          {field.required && <span className="text-slate-500"> *</span>}
        </span>
        {radioGroup}
        {help && (
          <p id={`${id}-help`} className="text-[11px] leading-tight text-slate-500">
            {help}
          </p>
        )}
      </div>
    );
  }

  const controlProps = {
    id,
    name: field.key,
    value,
    'aria-describedby': help ? `${id}-help` : undefined,
    'aria-invalid': invalid || undefined,
    'aria-required': field.required || undefined,
    'data-field-key': field.key,
  };

  return (
    <div className={field.multiline ? 'space-y-0.5 sm:col-span-2' : 'space-y-0.5'}>
      <label htmlFor={id} className="block text-xs font-medium text-slate-700">
        {field.label}
        {field.required && <span className="text-slate-500"> *</span>}
      </label>
      {field.multiline ? (
        <textarea
          {...controlProps}
          rows={2}
          readOnly={readOnly}
          maxLength={field.maxLength}
          className={textareaClass}
          onChange={event => onChange(event.target.value)}
        />
      ) : (
        <input
          {...controlProps}
          type="text"
          readOnly={readOnly}
          autoComplete="off"
          maxLength={field.maxLength}
          className={textFieldClass}
          onChange={event => onChange(event.target.value)}
        />
      )}
      {help && (
        <p id={`${id}-help`} className="text-[11px] leading-tight text-slate-500">
          {help}
        </p>
      )}
    </div>
  );
}
