import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useDailyRecordBootstrapPhase } from '@/context/DailyRecordContext';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { useCensusViewModel } from '@/features/census/hooks/useCensusViewModel';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { resolveCensusEmptyStateDiagnostic } from '@/features/census/controllers/censusEmptyStateDiagnostic';
import {
  buildEmptyDayPromptProps,
  buildRegisterContentProps,
  resolveCensusDayView,
  resolveCensusViewBranch,
} from '@/features/census/controllers/censusViewController';
import { readPostDeployRecentRecordRefreshMarker } from '@/services/config/postDeployRecentRecordRefresh';
import type { RenderCensusMedicalHandoffAction } from '../contracts/censusMedicalHandoffAction';

interface UseCensusViewScreenModelParams {
  selectedDay: number;
  selectedMonth: number;
  currentDateString: string;
  showBedManagerModal: boolean;
  onCloseBedManagerModal: () => void;
  renderMedicalHandoffAction?: RenderCensusMedicalHandoffAction;
  readOnly: boolean;
  accessProfile: CensusAccessProfile;
}

export const useCensusViewScreenModel = ({
  selectedDay,
  selectedMonth,
  currentDateString,
  showBedManagerModal,
  onCloseBedManagerModal,
  renderMedicalHandoffAction,
  readOnly,
  accessProfile,
}: UseCensusViewScreenModelParams) => {
  const auth = useAuth();
  const bootstrapPhase = useDailyRecordBootstrapPhase();
  const [hasPostDeployRefreshMarker, setHasPostDeployRefreshMarker] = useState(false);
  const viewModel = useCensusViewModel(currentDateString);

  const branch = useMemo(
    () =>
      resolveCensusViewBranch({
        beds: viewModel.beds,
      }),
    [viewModel.beds]
  );

  const emptyDayPromptProps = useMemo(() => {
    if (branch !== 'empty') {
      return null;
    }

    return buildEmptyDayPromptProps({
      selectedDay,
      selectedMonth,
      currentDateString,
      copySource: viewModel.copySource,
      onCreateDay: viewModel.createDay,
      readOnly,
    });
  }, [
    branch,
    currentDateString,
    readOnly,
    selectedDay,
    selectedMonth,
    viewModel.createDay,
    viewModel.copySource,
  ]);

  const registerContentProps = useMemo(() => {
    if (branch !== 'register' || !viewModel.beds) {
      return null;
    }

    return buildRegisterContentProps({
      currentDateString,
      readOnly,
      beds: viewModel.beds,
      visibleBeds: viewModel.visibleBeds,
      marginStyle: viewModel.marginStyle,
      stats: viewModel.stats,
      showBedManagerModal,
      onCloseBedManagerModal,
      renderMedicalHandoffAction,
      accessProfile,
    });
  }, [
    accessProfile,
    branch,
    currentDateString,
    onCloseBedManagerModal,
    renderMedicalHandoffAction,
    readOnly,
    showBedManagerModal,
    viewModel.beds,
    viewModel.marginStyle,
    viewModel.stats,
    viewModel.visibleBeds,
  ]);

  // Absence is a repository result, never a grace-period deadline.
  const effectiveBootstrapPhase =
    auth.remoteSyncStatus === 'bootstrapping' ? 'remote_runtime_bootstrapping' : bootstrapPhase;
  const emptyStateDiagnostic = resolveCensusEmptyStateDiagnostic({
    branch,
    currentDateString,
    todayDateString: getTodayISO(),
    isAuthenticated: auth.isAuthenticated,
    bootstrapPhase: effectiveBootstrapPhase,
    hasPostDeployRefreshMarker,
  });

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage marker is a browser-side deploy signal, not derivable during SSR-safe render
    setHasPostDeployRefreshMarker(Boolean(readPostDeployRecentRecordRefreshMarker()));
  }, [currentDateString]);

  return {
    dayView: resolveCensusDayView({
      registerContentProps,
      emptyDayPromptProps: emptyDayPromptProps
        ? { ...emptyDayPromptProps, emptyStateDiagnostic }
        : null,
      remoteSyncStatus: auth.remoteSyncStatus,
      bootstrapPhase,
    }),
  };
};
