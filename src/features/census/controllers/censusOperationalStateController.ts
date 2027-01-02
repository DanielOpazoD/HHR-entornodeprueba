import type { CSSProperties } from 'react';
import { resolveSyncIssue } from '@/shared/census/syncIssue';
import type { SyncStatus } from '@/context/dailyRecordContextContracts';
import type { DailyRecordBootstrapPhase } from '@/hooks/controllers/dailyRecordBootstrapController';
import type { CensusCopySource } from '../hooks/censusPromptController';
import type { BedDefinition } from '@/types/domain/beds';
import type { CensusStatistics as Statistics } from '@/services/calculations/statsCalculator';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import type { CensusEmptyStateDiagnostic } from '@/features/census/controllers/censusEmptyStateDiagnostic';
import type { RenderCensusMedicalHandoffAction } from '@/features/census/types/censusMedicalHandoffAction';
import type { RemoteSyncRuntimeStatus } from '@/services/repositories/repositoryConfig';

export type CensusViewBranch = 'empty' | 'register';

export interface ResolveCensusViewBranchParams {
  beds: DailyRecord['beds'] | null;
}

export interface BuildEmptyDayPromptPropsParams {
  selectedDay: number;
  selectedMonth: number;
  currentDateString: string;
  copySource: CensusCopySource;
  onCreateDay: (sourceDate: string) => Promise<boolean>;
  readOnly: boolean;
  emptyStateDiagnostic?: CensusEmptyStateDiagnostic;
}

export interface BuildRegisterContentPropsParams {
  currentDateString: string;
  readOnly: boolean;
  beds: DailyRecord['beds'];
  visibleBeds: BedDefinition[];
  marginStyle: CSSProperties;
  stats: Statistics | null;
  renderMedicalHandoffAction?: RenderCensusMedicalHandoffAction;
  accessProfile?: CensusAccessProfile;
}

export const resolveCensusViewBranch = ({
  beds,
}: ResolveCensusViewBranchParams): CensusViewBranch => (beds ? 'register' : 'empty');

export const buildEmptyDayPromptProps = ({
  selectedDay,
  selectedMonth,
  currentDateString,
  copySource,
  onCreateDay,
  readOnly,
  emptyStateDiagnostic,
}: BuildEmptyDayPromptPropsParams) => ({
  selectedDay,
  selectedMonth,
  currentDateString,
  copySource,
  onCreateDay,
  readOnly,
  ...(emptyStateDiagnostic ? { emptyStateDiagnostic } : {}),
});

export const buildRegisterContentProps = ({
  currentDateString,
  readOnly,
  beds,
  visibleBeds,
  marginStyle,
  stats,
  renderMedicalHandoffAction,
  accessProfile,
}: BuildRegisterContentPropsParams) => ({
  currentDateString,
  readOnly,
  beds,
  visibleBeds,
  marginStyle,
  stats,
  ...(renderMedicalHandoffAction ? { renderMedicalHandoffAction } : {}),
  ...(accessProfile ? { accessProfile } : {}),
});

/** What the census shows for the selected day: one closed state instead of loose flags. */
export type CensusDayView =
  | { kind: 'register'; registerContentProps: ReturnType<typeof buildRegisterContentProps> }
  | { kind: 'confirmedEmpty'; emptyDayPromptProps: ReturnType<typeof buildEmptyDayPromptProps> }
  | { kind: 'readFailed' }
  | { kind: 'loading' };

export interface ResolveCensusDayViewParams {
  registerContentProps: ReturnType<typeof buildRegisterContentProps> | null;
  emptyDayPromptProps: ReturnType<typeof buildEmptyDayPromptProps> | null;
  remoteSyncStatus: RemoteSyncRuntimeStatus;
  bootstrapPhase: DailyRecordBootstrapPhase;
}

/**
 * A record shows the register. Without one, only an absence the server confirmed, with the remote
 * runtime up, offers creating or copying the day; elapsed time and cached misses never do. A failed
 * read of this day is never «no data» (SAVE-01). A save error, of this day or another, is not an
 * input: it never opens the «could not check» box.
 */
export const resolveCensusDayView = ({
  registerContentProps,
  emptyDayPromptProps,
  remoteSyncStatus,
  bootstrapPhase,
}: ResolveCensusDayViewParams): CensusDayView => {
  if (registerContentProps) return { kind: 'register', registerContentProps };
  if (bootstrapPhase === 'remote_record_timeout') return { kind: 'readFailed' };
  if (
    emptyDayPromptProps &&
    bootstrapPhase === 'confirmed_empty' &&
    remoteSyncStatus !== 'bootstrapping'
  ) {
    return { kind: 'confirmedEmpty', emptyDayPromptProps };
  }
  return { kind: 'loading' };
};

export type CensusOperationalPhase =
  | 'loading_remote'
  | 'using_local_cache'
  | 'reconciling_remote'
  | 'remote_confirmed'
  | 'confirmed_empty'
  | 'sync_pending'
  | 'error';

export interface ResolveCensusOperationalStateInput {
  branch: CensusViewBranch;
  bootstrapPhase: DailyRecordBootstrapPhase;
  syncStatus: SyncStatus;
  hasRecord: boolean;
  isAuthenticated: boolean;
}

export interface CensusOperationalState {
  phase: CensusOperationalPhase;
  isSettled: boolean;
  shouldShowBanner: boolean;
  label: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
}

export const resolveCensusOperationalState = ({
  branch,
  bootstrapPhase,
  syncStatus,
  hasRecord,
  isAuthenticated,
}: ResolveCensusOperationalStateInput): CensusOperationalState => {
  const issue = resolveSyncIssue(
    syncStatus === 'error',
    'Comprueba tu conexión y vuelve a sincronizar el censo.'
  );
  if (issue) return { ...issue, phase: 'error', isSettled: false, shouldShowBanner: true };

  if (branch === 'empty') {
    if (bootstrapPhase === 'confirmed_empty') {
      return {
        phase: 'confirmed_empty',
        isSettled: true,
        shouldShowBanner: false,
        label: 'Día vacío confirmado',
        message: 'Ya se confirmó que no existe registro para esta fecha.',
        severity: 'info',
      };
    }

    return {
      phase: isAuthenticated ? 'sync_pending' : 'loading_remote',
      isSettled: false,
      shouldShowBanner: false,
      label: isAuthenticated ? 'Verificando censo' : 'Cargando censo',
      message:
        'Aún no se debe interpretar este día como vacío: la app está verificando los últimos datos.',
      severity: 'warning',
    };
  }

  if (hasRecord && bootstrapPhase === 'record_ready') {
    return {
      phase: 'remote_confirmed',
      isSettled: true,
      shouldShowBanner: false,
      label: 'Censo sincronizado',
      message: 'El registro diario está listo para operar.',
      severity: 'info',
    };
  }

  if (hasRecord && bootstrapPhase === 'local_only') {
    return {
      phase: 'using_local_cache',
      isSettled: false,
      shouldShowBanner: false,
      label: 'Mostrando copia local',
      message: 'El censo visible se mantiene disponible mientras se confirman los últimos datos.',
      severity: 'warning',
    };
  }

  if (hasRecord) {
    return {
      phase: 'reconciling_remote',
      isSettled: false,
      shouldShowBanner: false,
      label: 'Actualizando censo',
      message: 'El censo ya es visible mientras se confirman los últimos datos.',
      severity: 'info',
    };
  }

  return {
    phase: 'loading_remote',
    isSettled: false,
    shouldShowBanner: false,
    label: 'Cargando censo',
    message:
      'La app está cargando el registro diario antes de mostrar pacientes o confirmar vacío.',
    severity: 'info',
  };
};
