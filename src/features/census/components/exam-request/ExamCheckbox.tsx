import React from 'react';

interface ExamCheckboxProps {
  exam: string;
  categoryTitle: string;
  isSelected: boolean;
  onToggle?: (examKey: string) => void;
}

export const ExamCheckbox = React.memo(function ExamCheckbox({
  exam,
  categoryTitle,
  isSelected,
  onToggle,
}: ExamCheckboxProps) {
  return (
    <label
      className="lab-exam flex min-w-0 cursor-pointer items-center gap-1.5 hover:bg-slate-50"
      data-selected={isSelected || undefined}
    >
      {onToggle && (
        <input
          type="checkbox"
          className="size-3.5 shrink-0 cursor-pointer accent-teal-700 print:hidden"
          checked={isSelected}
          onChange={() => onToggle(`${categoryTitle}|${exam}`)}
        />
      )}
      <span
        aria-hidden="true"
        className="hidden size-3.5 shrink-0 items-center justify-center rounded-sm border border-black text-[12px] font-bold leading-none print:flex"
      >
        {isSelected && 'X'}
      </span>
      <span>{exam}</span>
    </label>
  );
});
