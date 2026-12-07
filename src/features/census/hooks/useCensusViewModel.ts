import { useMemo, type CSSProperties } from 'react';
import {
  useDailyRecordBeds,
  useDailyRecordBootstrapPhase,
  useDailyRecordMeta,
} from '@/context/DailyRecordContext';
import { useDailyRecordDayActions } from '@/context/useDailyRecordScopedActions';
import { calculateStats } from '@/services/calculations/statsCalculator';
import { useCensusPromptState } from '@/features/census/hooks/useCensusPromptState';
import { useTableConfig } from '@/context/TableConfigContext';
import { BEDS } from '@/constants/beds';
import {
  buildVisibleBedsFromSignature,
  resolveVisibleExtraBedsSignature,
} from '@/features/census/controllers/censusTableViewController';
import type { BedDefinition } from '@/types/domain/beds';

const EMPTY_VISIBLE_BEDS: BedDefinition[] = [];
const EMPTY_EXTRA_BEDS: string[] = [];

export const useCensusViewModel = (currentDateString: string) => {
  const beds = useDailyRecordBeds();
  const meta = useDailyRecordMeta();
  const { createDay } = useDailyRecordDayActions();
  const { config } = useTableConfig();

  // Only the empty-day prompt uses the copy source, and it mounts once the day is confirmed empty.
  // `!beds` alone is also true while the day is still loading, on every cold start.
  const bootstrapPhase = useDailyRecordBootstrapPhase();
  const copySource = useCensusPromptState(
    currentDateString,
    !beds && bootstrapPhase === 'confirmed_empty'
  );

  const activeExtraBeds = meta?.activeExtraBeds ?? EMPTY_EXTRA_BEDS;

  const stats = useMemo(() => {
    if (!beds) return null;
    return calculateStats(beds);
  }, [beds]);

  const marginStyle = useMemo<CSSProperties>(
    () => ({ padding: `0 ${config.pageMargin}px` }),
    [config.pageMargin]
  );

  const visibleExtraBedsSignature = beds
    ? resolveVisibleExtraBedsSignature({
        allBeds: BEDS,
        beds,
        activeExtraBeds,
      })
    : null;

  const visibleBeds = useMemo(() => {
    if (visibleExtraBedsSignature === null) {
      return EMPTY_VISIBLE_BEDS;
    }

    return buildVisibleBedsFromSignature(BEDS, visibleExtraBedsSignature);
  }, [visibleExtraBedsSignature]);

  return {
    beds,
    activeExtraBeds,
    stats,
    copySource,
    createDay,
    marginStyle,
    visibleBeds,
  };
};
