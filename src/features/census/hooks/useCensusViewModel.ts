import { useMemo, type CSSProperties } from 'react';
import { useCensusLogic } from '@/features/census/hooks/useCensusLogic';
import { useTableConfig } from '@/context/TableConfigContext';
import { BEDS } from '@/constants/beds';
import {
  buildVisibleBedsFromSignature,
  resolveVisibleExtraBedsSignature,
} from '@/features/census/controllers/censusTableViewController';
import type { BedDefinition } from '@/types/domain/beds';

const EMPTY_VISIBLE_BEDS: BedDefinition[] = [];

interface UseCensusViewModelResult extends ReturnType<typeof useCensusLogic> {
  marginStyle: CSSProperties;
  visibleBeds: BedDefinition[];
}

export const useCensusViewModel = (currentDateString: string): UseCensusViewModelResult => {
  const censusLogic = useCensusLogic(currentDateString);
  const { config } = useTableConfig();

  const marginStyle = useMemo<CSSProperties>(
    () => ({ padding: `0 ${config.pageMargin}px` }),
    [config.pageMargin]
  );

  const visibleExtraBedsSignature = censusLogic.beds
    ? resolveVisibleExtraBedsSignature({
        allBeds: BEDS,
        beds: censusLogic.beds,
        activeExtraBeds: censusLogic.activeExtraBeds,
      })
    : null;

  const visibleBeds = useMemo(() => {
    if (visibleExtraBedsSignature === null) {
      return EMPTY_VISIBLE_BEDS;
    }

    return buildVisibleBedsFromSignature(BEDS, visibleExtraBedsSignature);
  }, [visibleExtraBedsSignature]);

  return {
    ...censusLogic,
    marginStyle,
    visibleBeds,
  };
};
