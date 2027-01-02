/** «Gráficos», «Presión» and «Glicemia»: the same controls of the period, read as trends. */
import React, { useState } from 'react';
import type { VitalMeasure, VitalsHistoryRow } from '@/features/census/controllers/vitalSignsView';
import { summarizeVitals } from '@/features/census/controllers/vitalsHistoryPeriod';
import {
  isInVitalsSegment,
  showSegmentHours,
  VITALS_SPLITS,
  vitalsSegmentDay,
  vitalsSegments,
  type VitalsSplit,
} from '@/features/census/controllers/vitalsDaySegments';
import {
  showVitalMean,
  showVitalRange,
  type VitalSignKey,
} from '@/features/census/controllers/vitalsDisplay';
import type { VitalsDayHours } from '@/services/storage/tableConfigDefaults';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { VitalsChart, type VitalsChartSign } from './VitalsChart';
import { VitalValue } from './VitalsTable';
import { ChoiceButton, useElementWidth } from './vitalsUi';

export interface VitalsTrendProps {
  /** Controls of the period, newest first. */
  rows: VitalsHistoryRow[];
  span: [number, number];
  colorsVisible: boolean;
}

const CHARTS: VitalsChartSign[] = ['pa', 'fc', 'spo2', 'temp', 'fr', 'eva', 'hgt'];
const GAP = 12;
const TABLE =
  'w-full border-separate border-spacing-0 text-[12px] tabular-nums text-slate-700 [&_td]:border-b [&_td]:border-[#eef2f6] [&_td]:px-2 [&_td]:py-1 [&_td]:text-center [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-[#eef2f6] [&_th]:px-2 [&_th]:py-1 [&_thead_th]:bg-[#f4f7fa] [&_thead_th]:font-semibold [&_thead_th]:text-[#3b526b]';
const SMALL = 'text-[10.5px] font-normal text-slate-500';

const SplitPicker: React.FC<{
  title: string;
  split: VitalsSplit;
  onChange: (split: VitalsSplit) => void;
}> = ({ title, split, onChange }) => (
  <div className="mb-1 mt-2 flex flex-wrap items-center justify-between gap-1.5">
    <h4 className="text-[12px] font-semibold text-slate-700">{title}</h4>
    <div role="group" aria-label="Horario" className="flex gap-0.5">
      {VITALS_SPLITS.map(({ key, label }) => (
        <ChoiceButton
          key={key}
          selected={split === key}
          aria-pressed={split === key}
          onClick={() => onChange(key)}
        >
          {label}
        </ChoiceButton>
      ))}
    </div>
  </div>
);

export const VitalsChartsView: React.FC<VitalsTrendProps & { focus: VitalSignKey | null }> = ({
  rows,
  span,
  colorsVisible,
  focus,
}) => {
  const [host, width] = useElementWidth();
  const [cursor, setCursor] = useState<string | null>(null);
  const columns = width >= 560 ? 2 : 1;
  return (
    <div
      ref={host}
      className="grid gap-x-3 gap-y-2"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {CHARTS.filter(sign => rows.some(row => row.cells[sign])).map(sign => (
        <VitalsChart
          key={sign}
          sign={sign}
          rows={rows}
          span={span}
          width={Math.floor((width - GAP * (columns - 1)) / columns)}
          height={104}
          colorsVisible={colorsVisible}
          cursor={cursor}
          onCursor={setCursor}
          highlighted={focus === sign}
        />
      ))}
    </div>
  );
};

type VitalsSplitProps = VitalsTrendProps & { dayHours: VitalsDayHours };

const PRESSURE_MEASURES: ReadonlyArray<{ measure: VitalMeasure; label: string }> = [
  { measure: 'systolic', label: 'PAS' },
  { measure: 'diastolic', label: 'PAD' },
  { measure: 'pam', label: 'PAM' },
  { measure: 'fc', label: 'FC' },
];

export const VitalsPressureView: React.FC<VitalsSplitProps> = ({
  rows,
  span,
  colorsVisible,
  dayHours,
}) => {
  const [host, width] = useElementWidth();
  const [cursor, setCursor] = useState<string | null>(null);
  const [split, setSplit] = useState<VitalsSplit>('shift');
  const chart = { rows, span, width, colorsVisible, cursor, onCursor: setCursor };
  const lines = [
    { key: 'all', label: 'Todo el período', hours: '', rows },
    ...vitalsSegments(split, dayHours).map(segment => ({
      ...segment,
      hours: showSegmentHours(segment),
      rows: rows.filter(row => isInVitalsSegment(row, segment)),
    })),
  ];
  return (
    <div ref={host}>
      <VitalsChart sign="pa" height={170} {...chart} />
      <p className="mb-2 mt-0.5 flex flex-wrap items-center gap-x-3 text-[11px] text-slate-500">
        <span>
          <i className="mr-1 inline-block h-2 w-3.5 bg-[#cfd6df]" />
          PAS–PAD
        </span>
        <span>
          <i className="mr-1 inline-block w-3.5 border-t-2 border-dashed border-slate-600 align-middle" />
          PAM
        </span>
        {colorsVisible && (
          <span>
            <i className="mr-1 inline-block h-2 w-3.5 bg-[#e4eeec]" />
            rango normal de PAS
          </span>
        )}
      </p>
      <VitalsChart sign="fc" height={92} {...chart} />
      <SplitPicker title="Promedio y rango" split={split} onChange={setSplit} />
      <div className="overflow-x-auto rounded-lg border border-[#d8e2ec]">
        <table className={TABLE}>
          <thead>
            <tr>
              <th scope="col" className="text-left">
                Horario
              </th>
              {PRESSURE_MEASURES.map(item => (
                <th key={item.measure} scope="col">
                  {item.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map(item => (
              <tr key={item.key}>
                <th scope="row" className="text-left font-normal">
                  {item.label} <small className={SMALL}>{item.hours}</small>
                </th>
                {PRESSURE_MEASURES.map(({ measure }) => {
                  const summary = summarizeVitals(item.rows, measure);
                  return (
                    <td key={measure}>
                      {summary ? (
                        <>
                          <b className="font-semibold">{showVitalMean(measure, summary)}</b>
                          <small className={`block ${SMALL}`}>{showVitalRange(summary)}</small>
                        </>
                      ) : (
                        '·'
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export const VitalsGlycemiaView: React.FC<VitalsSplitProps> = ({
  rows,
  span,
  colorsVisible,
  dayHours,
}) => {
  const [host, width] = useElementWidth();
  const [cursor, setCursor] = useState<string | null>(null);
  const [split, setSplit] = useState<VitalsSplit>('shift');
  const segments = vitalsSegments(split, dayHours);
  const measured = rows.filter(row => row.cells.hgt || row.cells.ins);
  const days = [...new Set(measured.map(row => vitalsSegmentDay(row, segments)))];
  return (
    <div ref={host}>
      <VitalsChart
        sign="hgt"
        height={150}
        {...{ rows, span, width, colorsVisible, cursor, onCursor: setCursor }}
      />
      {measured.length > 0 && (
        <>
          <SplitPicker title="Glicemia por día" split={split} onChange={setSplit} />
          <div className="overflow-x-auto rounded-lg border border-[#d8e2ec]">
            <table className={TABLE}>
              <thead>
                <tr>
                  <th scope="col" className="text-left">
                    Día
                  </th>
                  {segments.map(segment => (
                    <th key={segment.key} scope="col">
                      {segment.label}
                      <small className={`block ${SMALL}`}>{showSegmentHours(segment)}</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {days.map(day => (
                  <tr key={day}>
                    <th scope="row" className="text-left font-normal">
                      {formatDateDDMMYYYY(day).slice(0, 5)}
                    </th>
                    {segments.map(segment => {
                      // Oldest first, as the day went.
                      const found = measured
                        .filter(
                          row =>
                            vitalsSegmentDay(row, segments) === day &&
                            isInVitalsSegment(row, segment)
                        )
                        .reverse();
                      return (
                        <td key={segment.key}>
                          <span className="inline-flex flex-wrap justify-center gap-x-3 gap-y-1">
                            {found.length === 0 && '·'}
                            {found.map(row => (
                              <span key={row.key} className="whitespace-nowrap">
                                {row.cells.hgt && (
                                  <VitalValue cell={row.cells.hgt} colorsVisible={colorsVisible} />
                                )}
                                <small className={`block ${SMALL}`}>
                                  {[row.time, row.cells.ins?.value].filter(Boolean).join(' · ')}
                                </small>
                              </span>
                            ))}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
