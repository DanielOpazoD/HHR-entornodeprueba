/**
 * Patients of one laboratory request: a tab per patient with the count of marked exams and a
 * button to remove it, and «+ Paciente» with the census list to add or remove patients. Screen
 * only; the forms print one page each.
 */

import React, { useRef, useState } from 'react';
import clsx from 'clsx';
import { ChevronDown, ChevronUp, Plus, X } from 'lucide-react';
import type {
  ExamRequestCandidate,
  ExamRequestOrder,
} from '@/features/census/components/exam-request/useExamRequestOrders';

/** Ids that tie each tab to the form it shows; the dialog gives the same ids to the forms. */
export const examRequestTabId = (prefix: string, index: number): string => `${prefix}-tab-${index}`;
export const examRequestPanelId = (prefix: string, index: number): string =>
  `${prefix}-panel-${index}`;

interface ExamRequestPatientTabsProps {
  idPrefix: string;
  candidates: ExamRequestCandidate[];
  orders: ExamRequestOrder[];
  activeKey: string | undefined;
  isIncluded: (key: string) => boolean;
  onSelect: (key: string) => void;
  onTogglePatient: (key: string) => void;
}

export const ExamRequestPatientTabs: React.FC<ExamRequestPatientTabsProps> = ({
  idPrefix,
  candidates,
  orders,
  activeKey,
  isIncluded,
  onSelect,
  onTogglePatient,
}) => {
  const [pickerOpen, setPickerOpen] = useState(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = orders.findIndex(order => order.key === activeKey);
  React.useLayoutEffect(() => {
    const tab = tabRefs.current[activeIndex];
    tab?.parentElement?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeKey, activeIndex]);
  // Arrows, Home and End move between patients, as in any tab list.
  const onTabKeyDown = (event: React.KeyboardEvent, index: number): void => {
    const last = orders.length - 1;
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % orders.length
        : event.key === 'ArrowLeft'
          ? (index - 1 + orders.length) % orders.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    const target = next === null ? undefined : orders[next];
    if (next === null || !target) return;
    event.preventDefault();
    onSelect(target.key);
    tabRefs.current[next]?.focus();
  };
  return (
    <div className="min-w-0 flex-1 basis-[30rem] print:hidden">
      <div className="flex items-center gap-1.5">
        <div
          role="tablist"
          aria-label="Pacientes de la solicitud"
          className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:thin]"
        >
          {orders.map((order, index) => {
            const selected = order.key === activeKey;
            const name = order.patient.patientName.trim();
            return (
              <span
                key={order.key}
                role="presentation"
                className={clsx(
                  'inline-flex min-h-8 shrink-0 items-center rounded-md border text-xs font-semibold transition-colors',
                  selected
                    ? 'max-w-full border-teal-200 bg-teal-50 text-teal-900'
                    : 'max-w-48 border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                )}
              >
                <button
                  ref={element => {
                    tabRefs.current[index] = element;
                  }}
                  type="button"
                  role="tab"
                  id={examRequestTabId(idPrefix, index)}
                  aria-controls={examRequestPanelId(idPrefix, index)}
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => onSelect(order.key)}
                  onKeyDown={event => onTabKeyDown(event, index)}
                  title={name}
                  className="inline-flex min-h-[30px] min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700"
                >
                  <span className="font-bold">{order.label}</span>
                  <span className={selected ? 'min-w-0 break-words' : 'truncate font-medium'}>
                    {name}
                  </span>
                  {orders.length > 1 && order.copies > 1 && (
                    <span
                      className="shrink-0 text-[11px] font-semibold text-teal-700"
                      aria-label={`${order.copies} copias`}
                    >
                      ×{order.copies}
                    </span>
                  )}
                  <span
                    className={clsx(
                      'shrink-0 rounded-full bg-white/80 px-1.5 text-[10px] tabular-nums ring-1 ring-slate-200',
                      orders.length === 1 && 'sm:hidden'
                    )}
                    aria-label={`${order.selectedExams.size} exámenes marcados`}
                  >
                    {order.selectedExams.size}
                  </span>
                </button>
                {/* The request keeps at least one patient. */}
                {orders.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Quitar a ${name} de la solicitud`}
                    title="Quitar de la solicitud"
                    onClick={() => onTogglePatient(order.key)}
                    className="mr-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-white hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600"
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
              </span>
            );
          })}
        </div>
        <button
          type="button"
          aria-expanded={pickerOpen}
          onClick={() => setPickerOpen(open => !open)}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-dashed border-slate-300 px-2.5 text-[12px] font-semibold text-slate-600 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600"
        >
          <Plus size={14} aria-hidden="true" />
          Paciente
          {pickerOpen ? (
            <ChevronUp size={13} aria-hidden="true" />
          ) : (
            <ChevronDown size={13} aria-hidden="true" />
          )}
        </button>
      </div>
      {pickerOpen && (
        <fieldset className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 rounded-lg border border-slate-200 bg-slate-50/60 p-2 lg:grid-cols-3">
          <legend className="sr-only">Pacientes del censo para esta solicitud</legend>
          {candidates
            .filter(
              (candidate, index) => candidates.findIndex(c => c.key === candidate.key) === index
            )
            .map(candidate => {
              const included = isIncluded(candidate.key);
              return (
                <label
                  key={candidate.key}
                  className="flex min-w-0 cursor-pointer items-center gap-1.5 text-[12px] text-slate-700"
                >
                  <input
                    type="checkbox"
                    checked={included}
                    // The request keeps at least one patient.
                    disabled={included && orders.length === 1}
                    onChange={() => onTogglePatient(candidate.key)}
                    className="h-3.5 w-3.5 accent-emerald-600"
                  />
                  <span className="font-bold">{candidate.label}</span>
                  <span className="truncate uppercase">{candidate.patient.patientName.trim()}</span>
                </label>
              );
            })}
        </fieldset>
      )}
    </div>
  );
};
