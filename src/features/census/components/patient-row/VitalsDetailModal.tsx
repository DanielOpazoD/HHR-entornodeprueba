/**
 * Detail window of the census "Signos vitales" column: the latest value and trend of every sign,
 * the history of the chosen period as a table or charts, blood pressure and glycaemia. Values keep
 * the census cell's severity tone. Informational only: nothing here is saved.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PatientFluidBalance } from '@/types/domain/patient';
import { FluidBalanceDetail } from './FluidBalanceDetail';
import { Activity } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import {
  buildVitalsHistory,
  type VitalSignsView,
  type VitalSignsProfile,
  type VitalsHistoryRow,
} from '@/features/census/controllers/vitalSignsView';
import {
  DEFAULT_VITALS_PERIOD,
  filterVitalsPeriod,
  resolveVitalsReference,
  type VitalsDateRange,
  type VitalsPeriod,
} from '@/features/census/controllers/vitalsHistoryPeriod';
import {
  describeVitalsControl,
  type VitalSignKey,
} from '@/features/census/controllers/vitalsDisplay';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { resolveVitalSignsProfile } from '@/features/census/domain/vitalSignsProfileResolver';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { printHtmlDocument } from '@/features/census/services/printIframeDocument';
import { VitalsSummaryStrip } from '../vital-signs/VitalsSummaryStrip';
import { VitalsWorkspace, type VitalsView } from '../vital-signs/VitalsWorkspace';
import { buildVitalsPrintHtml } from '../vital-signs/vitalsPrint';
import { CopyButton, FeedbackButton } from '../vital-signs/vitalsUi';
import { FluidBalanceView } from '../vital-signs/FluidBalanceView';
import { useFluidBalance, useStayVitals } from '../vital-signs/useStayVitals';

/** Where a split day keeps this episode's vitals history (D10). */
export interface ClinicalDerivedVitalsSource {
  date: string;
  clinicalEpisodeId: string;
  layoutGeneration: string;
  dayRevision?: number;
}

type ResolvedVitalsHistory = {
  status: 'resolved';
  history: PatientVitalSigns[] | null | undefined;
};

type VitalsHistoryReadState =
  | ResolvedVitalsHistory
  | { status: 'loading' | 'unavailable'; previous: ResolvedVitalsHistory | null };

/** The detail history: the stored history, or the latest reading alone when there is none. */
export const resolveVitalsDetailHistory = (
  vitalSignsHistory: PatientVitalSigns[] | undefined,
  latestReading: PatientVitalSigns | undefined
): PatientVitalSigns[] =>
  vitalSignsHistory?.length ? vitalSignsHistory : latestReading ? [latestReading] : [];

/** Read on opening, revision change or retry; a failed read never means absent history. */
export const useClinicalDerivedVitalsHistory = (
  source: ClinicalDerivedVitalsSource | undefined
): VitalsHistoryReadState & { retry: () => void } => {
  const date = source?.date;
  const clinicalEpisodeId = source?.clinicalEpisodeId;
  const layoutGeneration = source?.layoutGeneration;
  const dayRevision = source?.dayRevision;
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const sourceKey = JSON.stringify([date, layoutGeneration, clinicalEpisodeId]);
  const key = JSON.stringify([date, layoutGeneration, clinicalEpisodeId, dayRevision, attempt]);
  const [answer, setAnswer] = useState<{
    key: string;
    sourceKey: string;
    state: VitalsHistoryReadState;
  } | null>(null);

  useEffect(() => {
    if (!date || !clinicalEpisodeId || !layoutGeneration) return undefined;
    let active = true;
    const resolve = (state: ResolvedVitalsHistory | { status: 'unavailable' }) => {
      if (active)
        setAnswer(previous => ({
          key,
          sourceKey,
          state:
            state.status === 'resolved'
              ? state
              : {
                  status: 'unavailable',
                  previous:
                    previous?.sourceKey === sourceKey
                      ? previous.state.status === 'resolved'
                        ? previous.state
                        : previous.state.previous
                      : null,
                },
        }));
    };
    import('@/services/repositories/dailyRecordClinicalDerivedReadService')
      .then(service =>
        service.readClinicalDerivedEpisodeForDisplay(date, layoutGeneration, clinicalEpisodeId)
      )
      .then(result =>
        resolve(
          result.status === 'resolved'
            ? { status: 'resolved', history: result.doc?.vitalSignsHistory }
            : { status: 'unavailable' }
        )
      )
      .catch(() => resolve({ status: 'unavailable' }));
    return () => {
      active = false;
    };
  }, [date, clinicalEpisodeId, layoutGeneration, sourceKey, key]);

  if (!source) return { status: 'resolved', history: undefined, retry };
  if (answer?.key === key) return { ...answer.state, retry };
  return {
    status: 'loading',
    previous:
      answer?.sourceKey === sourceKey
        ? answer.state.status === 'resolved'
          ? answer.state
          : answer.state.previous
        : null,
    retry,
  };
};

interface VitalsDetailModalProps {
  patientName: string;
  /** Identifies the patient on the printed sheet. */
  rut?: string;
  /** Eloísa encounter and admission day: with both, the whole stay can be read on demand. */
  encounterId?: string;
  admissionDate?: string;
  vitals?: VitalSignsView;
  fluidBalance?: PatientFluidBalance;
  censusDate?: string;
  /** The day's embedded history and latest reading. */
  vitalSignsHistory?: PatientVitalSigns[];
  latestReading?: PatientVitalSigns;
  /** Split day only: the episode document whose history, when it has one, replaces the embedded. */
  episodeDocument?: ClinicalDerivedVitalsSource;
  age?: string;
  birthDate?: string;
  profile: VitalSignsProfile;
  /** False once an admin turned off the colours of values out of range. */
  colorsVisible?: boolean;
  onClose: () => void;
}

/** Newest first, whatever order the source kept; a control without a readable date goes last. */
const newestFirst = (rows: VitalsHistoryRow[]): VitalsHistoryRow[] =>
  [...rows].sort((left, right) => (right.at || 0) - (left.at || 0));

type HistoryNotice = 'loading' | 'unavailable' | 'refresh_failed';

/** The history to show and what to say about it; a failed read never means absent history. */
const resolveStoredHistory = (
  read: ReturnType<typeof useClinicalDerivedVitalsHistory>,
  embedded: PatientVitalSigns[] | undefined
): { storedHistory: PatientVitalSigns[] | undefined; notice?: HistoryNotice } => {
  const from = (history: PatientVitalSigns[] | null | undefined) =>
    history === undefined ? embedded : (history ?? undefined);
  if (read.status === 'resolved') return { storedHistory: from(read.history) };
  if (read.previous) {
    return {
      storedHistory: from(read.previous.history),
      notice: read.status === 'unavailable' ? 'refresh_failed' : undefined,
    };
  }
  return { storedHistory: embedded, notice: embedded?.length ? undefined : read.status };
};

const viewOf = (sign: VitalSignKey): VitalsView =>
  sign === 'pa' || sign === 'pam' ? 'pressure' : sign === 'hgt' ? 'glycemia' : 'charts';

export const VitalsDetailModal: React.FC<VitalsDetailModalProps> = ({
  patientName,
  rut,
  encounterId,
  admissionDate,
  vitals,
  fluidBalance,
  censusDate,
  vitalSignsHistory,
  latestReading,
  episodeDocument,
  age,
  birthDate,
  profile,
  colorsVisible = true,
  onClose,
}) => {
  const documentHistory = useClinicalDerivedVitalsHistory(episodeDocument);
  const { storedHistory, notice } = resolveStoredHistory(documentHistory, vitalSignsHistory);
  const day = censusDate ?? episodeDocument?.date;
  const stay = useStayVitals({ encounterId, admissionDate, censusDate: day });
  const balance = useFluidBalance({ encounterId, censusDate: day });
  const stored = resolveVitalsDetailHistory(storedHistory, latestReading);
  const history = stay.state.phase === 'ready' ? stay.state.records : stored;
  const profileOf = (record: PatientVitalSigns): VitalSignsProfile => {
    if (birthDate) {
      return resolveVitalSignsProfile({ age, birthDate, referenceDate: record.recordedDate });
    }

    // An undated age cannot safely reconstruct an older measurement. Keep only
    // the latest row consistent with the census cell and leave older rows neutral.
    return record.recordedDate === vitals?.recordedDate && record.recordedAt === vitals?.recordedAt
      ? profile
      : 'unknown';
  };
  const rows = newestFirst(buildVitalsHistory(history, profileOf));
  const [period, setPeriod] = useState<VitalsPeriod>(DEFAULT_VITALS_PERIOD);
  // Until someone edits a date, the range follows the history, which may still be loading.
  const [editedDates, setEditedDates] = useState<Partial<VitalsDateRange>>({});
  const [view, setView] = useState<VitalsView>('table');
  const [focus, setFocus] = useState<VitalSignKey | null>(null);
  const printing = useRef<AbortController | null>(null);
  useEffect(() => () => printing.current?.abort(), []);

  const dates: VitalsDateRange = {
    from: editedDates.from ?? rows.at(-1)?.recordedDate ?? '',
    to: editedDates.to ?? rows[0]?.recordedDate ?? '',
  };
  const reference = resolveVitalsReference(rows, day);
  const inPeriod = filterVitalsPeriod(rows, period, reference, dates);
  const historyKnown = notice !== 'loading' && notice !== 'unavailable';
  const [lastControl] = inPeriod;
  // On paper nobody can look up what "Todo" covered, so the sheet says it.
  const measuredPeriod =
    period === 'dates'
      ? `Del ${formatDateDDMMYYYY(dates.from)} al ${formatDateDDMMYYYY(dates.to)}`
      : period === 'all'
        ? undefined
        : `Últim${period === 168 ? 'os 7 días' : `as ${period} horas`}`;
  const printedPeriod = (): string => {
    if (measuredPeriod) return measuredPeriod;
    if (stay.state.phase !== 'ready') return 'Todos los controles guardados en HHR';
    return stay.state.complete ? 'Toda la estadía' : 'Estadía, puede faltar algún control';
  };
  const print = async (): Promise<void> => {
    printing.current?.abort();
    const controller = new AbortController();
    printing.current = controller;
    await printHtmlDocument(
      buildVitalsPrintHtml({
        patientName,
        rut,
        age,
        period: printedPeriod(),
        rows: inPeriod,
        colorsVisible,
      }),
      controller.signal
    );
  };
  const actions = (className: string) =>
    lastControl &&
    historyKnown &&
    view !== 'balance' && (
      <>
        <CopyButton
          label="Copiar"
          title={`Copiar el control del ${lastControl.when}`}
          text={describeVitalsControl(lastControl)}
          className={buttonClassName('outline', 'sm', className)}
        />
        <FeedbackButton
          label="Imprimir"
          done="Imprimir"
          failed="No se pudo imprimir"
          title="Imprimir los controles del período"
          action={print}
          className={buttonClassName('outline', 'sm', className)}
        />
      </>
    );

  return (
    <BaseModal
      isOpen
      onClose={onClose}
      title={`Signos vitales — ${patientName}`}
      icon={<Activity size={18} />}
      size="3xl"
      dataModule="census-vitals"
      headerActions={actions('hidden sm:inline-flex')}
      bodyClassName="max-h-[75vh] px-5 py-4 sm:flex sm:max-h-[calc(100dvh-7rem)] sm:flex-col"
    >
      <div className="space-y-3 sm:flex sm:min-h-0 sm:flex-col">
        {rows.length > 0 ? (
          <VitalsSummaryStrip
            rows={rows}
            censusDate={day}
            fluidBalance={fluidBalance}
            colorsVisible={colorsVisible}
            onOpenSign={
              historyKnown
                ? sign => {
                    setFocus(sign);
                    setView(viewOf(sign));
                  }
                : undefined
            }
            onOpenBalance={historyKnown && balance.available ? () => setView('balance') : undefined}
          />
        ) : (
          <FluidBalanceDetail balance={fluidBalance} censusDate={day} />
        )}

        {notice === 'loading' && (
          <p role="status" className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">
            Cargando historial…
          </p>
        )}
        {(notice === 'unavailable' || notice === 'refresh_failed') && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800"
          >
            <span>
              {notice === 'refresh_failed'
                ? 'No se pudo actualizar el historial'
                : 'Historial no disponible'}
            </span>
            <button
              type="button"
              onClick={documentHistory.retry}
              className="rounded px-2 py-1 font-semibold underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1"
            >
              Reintentar
            </button>
          </div>
        )}

        {rows.length > 0 && historyKnown && (
          <VitalsWorkspace
            rows={rows}
            inPeriod={inPeriod}
            reference={reference}
            period={period}
            onPeriod={setPeriod}
            dates={dates}
            onDates={change => setEditedDates(current => ({ ...current, ...change }))}
            view={view}
            onView={next => {
              setFocus(null);
              setView(next);
            }}
            focus={focus}
            colorsVisible={colorsVisible}
            stay={{
              ...stay,
              load: () => stay.load(stored, () => setPeriod('all')),
            }}
            balance={
              balance.available &&
              day && (
                <FluidBalanceView
                  {...balance}
                  patient={{ patientName, rut, age }}
                  censusDate={day}
                  admissionDate={admissionDate}
                  period={period}
                  periodName={measuredPeriod ?? 'Toda la estadía'}
                  dates={dates}
                  saved={fluidBalance}
                />
              )
            }
          />
        )}
        {lastControl && historyKnown && view !== 'balance' && (
          <div className="sticky -bottom-4 z-30 -mx-5 -mb-4 flex gap-2 border-t border-slate-100 bg-white px-5 py-2 sm:hidden">
            {actions('!min-h-11 flex-1')}
          </div>
        )}
      </div>
    </BaseModal>
  );
};
