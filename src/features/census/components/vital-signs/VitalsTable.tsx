/** Controls of the period grouped by day; the hour stays in view while the columns scroll. */
import React, { useId, useState } from 'react';
import {
  VITALS_HISTORY_COLUMNS,
  type VitalsHistoryCell,
  type VitalsHistoryRow,
} from '@/features/census/controllers/vitalSignsView';
import { isAlteredRow, summarizeVitals } from '@/features/census/controllers/vitalsHistoryPeriod';
import {
  describeVitalsControl,
  showVital,
  showVitalMean,
  showVitalRange,
  VITAL_DEVIATION_TEXT,
  VITAL_SIGNS,
  vitalMark,
} from '@/features/census/controllers/vitalsDisplay';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { VITAL_STATUS_TEXT, visibleVitalStatus } from '../patient-row/vitalStatusTone';
import { ChoiceButton, CopyButton } from './vitalsUi';

type Columns = typeof VITALS_HISTORY_COLUMNS;

const HEAD = 'sticky top-0 z-20 bg-[#f4f7fa] font-semibold text-[#3b526b]';
const SIDE = 'sticky left-0 text-left';

export const VitalValue: React.FC<{ cell: VitalsHistoryCell; colorsVisible: boolean }> = ({
  cell,
  colorsVisible,
}) => {
  const mark = colorsVisible ? vitalMark(cell) : '';
  const status = visibleVitalStatus(cell.status, colorsVisible);
  // A sign without ranges, such as PAM, reads like any normal value.
  const tone = VITAL_STATUS_TEXT[status === 'neutral' ? 'normal' : status];
  return (
    <span className={`whitespace-nowrap ${tone} ${mark ? 'font-bold' : ''}`}>
      {mark && (
        <span aria-hidden="true" className="mr-0.5 text-[8px]">
          {mark}
        </span>
      )}
      <span>{showVital(cell.value)}</span>
      {mark && cell.deviation && (
        <span className="sr-only">{VITAL_DEVIATION_TEXT[cell.deviation]}</span>
      )}
    </span>
  );
};

const SummaryRow: React.FC<{ rows: VitalsHistoryRow[]; columns: Columns }> = ({
  rows,
  columns,
}) => (
  <tr className="bg-[#fafcfd] font-semibold">
    <th scope="row" className={`${SIDE} z-10 bg-[#fafcfd] font-semibold`}>
      Prom.
      <small className="block text-[10.5px] font-normal text-slate-500">mín–máx</small>
    </th>
    {columns.map(({ key }) => {
      const measure = VITAL_SIGNS.find(sign => sign.key === key)?.measure;
      const summary = measure && summarizeVitals(rows, measure);
      if (!summary) return <td key={key}>·</td>;
      const diastolic = key === 'pa' ? summarizeVitals(rows, 'diastolic') : null;
      return (
        <td key={key}>
          {showVitalMean(measure, summary)}
          {diastolic && `/${showVitalMean('diastolic', diastolic)}`}
          <small className="block text-[10.5px] font-normal text-slate-500">
            {showVitalRange(summary)}
            {key === 'pa' && ' (PAS)'}
          </small>
        </td>
      );
    })}
  </tr>
);

const ControlRow: React.FC<{
  row: VitalsHistoryRow;
  columns: Columns;
  colorsVisible: boolean;
}> = ({ row, columns, colorsVisible }) => {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const detail = [row.author || row.authorRole, row.observations || 'Sin observaciones']
    .filter(Boolean)
    .join(' · ');
  const tone = open ? 'bg-[#f5f9fc]' : 'bg-white group-hover:bg-[#f5f9fc]';
  return (
    <>
      <tr className="group cursor-pointer" onClick={() => setOpen(value => !value)}>
        <th scope="row" className={`${SIDE} z-10 font-normal ${tone}`}>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? detailId : undefined}
            onClick={event => {
              event.stopPropagation();
              setOpen(value => !value);
            }}
            className="rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 [@media(pointer:coarse)]:min-h-9 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:text-left"
          >
            {row.time || 'Sin hora'}
            {row.observations && (
              <>
                <span
                  aria-hidden="true"
                  className="align-super text-[10px] leading-[0] text-teal-700"
                >
                  •
                </span>
                <span className="sr-only">, con observación</span>
              </>
            )}
          </button>
        </th>
        {columns.map(({ key }) => {
          const cell = row.cells[key];
          return (
            <td key={key} className={tone}>
              {cell ? <VitalValue cell={cell} colorsVisible={colorsVisible} /> : '·'}
            </td>
          );
        })}
      </tr>
      {open && (
        <tr id={detailId}>
          <td colSpan={columns.length + 1} className="!whitespace-normal bg-[#f5f9fc] !text-left">
            <div className="sticky left-2 w-fit max-w-[min(70vw,42rem)] whitespace-pre-wrap break-words">
              {detail}
              <CopyButton
                label="Copiar control"
                text={describeVitalsControl(row)}
                className="ml-2 rounded font-semibold text-[#005f5a] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
              />
            </div>
          </td>
        </tr>
      )}
    </>
  );
};

/** `rows` are the controls of the period, newest first. */
export const VitalsTable: React.FC<{ rows: VitalsHistoryRow[]; colorsVisible: boolean }> = ({
  rows,
  colorsVisible,
}) => {
  const [onlyAltered, setOnlyAltered] = useState(false);
  const [withSummary, setWithSummary] = useState(false);
  const altered = rows.filter(isAlteredRow);
  // "0 altered" must never stand for "nobody could classify these controls".
  const classified = rows.every(row => row.profile !== 'unknown');
  // Without colours there is no visible reason for the filter, so it goes with them.
  const canFilter = colorsVisible && classified;
  const shown = onlyAltered && canFilter ? altered : rows;
  const columns = VITALS_HISTORY_COLUMNS.filter(({ key }) => rows.some(row => row.cells[key]));
  const days = [...new Set(shown.map(row => row.recordedDate))];

  return (
    <>
      <div className="mb-1.5 flex flex-wrap items-center gap-0.5">
        {canFilter && (
          <ChoiceButton
            selected={onlyAltered}
            aria-pressed={onlyAltered}
            disabled={altered.length === 0 && !onlyAltered}
            onClick={() => setOnlyAltered(value => !value)}
          >
            Solo alterados ({altered.length})
          </ChoiceButton>
        )}
        <ChoiceButton
          selected={withSummary}
          aria-pressed={withSummary}
          onClick={() => setWithSummary(value => !value)}
        >
          Promedio y rango
        </ChoiceButton>
        {colorsVisible && !classified && (
          <p className="ml-1 text-[11px] text-slate-500">
            Sin fecha de nacimiento no se marcan los controles anteriores.
          </p>
        )}
      </div>
      <div className="relative isolate max-h-[45vh] min-h-32 overflow-auto rounded-lg sm:max-h-none border border-[#d8e2ec]">
        <table className="w-full border-separate border-spacing-0 text-[12px] tabular-nums text-slate-700 [&_td]:whitespace-nowrap [&_td]:border-b [&_td]:border-[#eef2f6] [&_td]:px-1.5 [&_td]:py-1 [&_td]:text-center [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-[#eef2f6] [&_th]:px-2 [&_th]:py-1">
          <thead>
            <tr>
              <th scope="col" className={`${HEAD} left-0 z-30 text-left`}>
                Hora
              </th>
              {columns.map(column => (
                <th key={column.key} scope="col" className={`${HEAD} text-center`}>
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          {withSummary && (
            <tbody>
              <SummaryRow rows={rows} columns={columns} />
            </tbody>
          )}
          {days.map(day => (
            <tbody key={day}>
              <tr>
                <th
                  scope="rowgroup"
                  colSpan={columns.length + 1}
                  className="bg-[#f4f7fa] !py-0.5 text-left text-[11px] font-semibold text-slate-500"
                >
                  <span className="sticky left-2">{formatDateDDMMYYYY(day).slice(0, 5)}</span>
                </th>
              </tr>
              {shown
                .filter(row => row.recordedDate === day)
                .map(row => (
                  <ControlRow
                    key={row.key}
                    row={row}
                    columns={columns}
                    colorsVisible={colorsVisible}
                  />
                ))}
            </tbody>
          ))}
          {shown.length === 0 && (
            <tbody>
              <tr>
                <td colSpan={columns.length + 1} className="!py-4 text-slate-500">
                  Ningún control fuera de rango en este período.
                </td>
              </tr>
            </tbody>
          )}
        </table>
      </div>
    </>
  );
};
