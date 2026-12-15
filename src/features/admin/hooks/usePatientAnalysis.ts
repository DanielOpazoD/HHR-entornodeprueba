import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCurrentUserEmail } from '@/services/admin/utils/auditUtils';
import {
  executeAnalyzePatients,
  executeMigratePatients,
  executeResolvePatientConflict,
  type AnalysisResult,
  type MigrationResult,
} from '@/features/admin/patient-flow/patientAnalysisUseCase';
import {
  defaultDailyRecordAnalysisPort,
  type DailyRecordAnalysisPort,
} from '@/application/ports/dailyRecordPort';
import {
  defaultPatientMasterWritePort,
  type PatientMasterWritePort,
} from '@/features/admin/patient-flow/patientMasterPort';
import { defaultAuditPort, type AuditPort } from '@/application/ports/auditPort';
import { resolveApplicationOutcomeMessage } from '@/shared/contracts/applicationOutcomeMessage';
import { patientAnalysisLogger } from '@/hooks/hookLoggers';
import {
  DAILY_RECORD_STORE_CHANGED_EVENT,
  type DailyRecordStoreChangedEventDetail,
} from '@/services/storage/indexeddb/indexedDbRecordEvents';

export type {
  Conflict,
  AnalysisResult,
} from '@/features/admin/patient-flow/patientAnalysisUseCase';

export interface PatientAnalysisDependencies {
  dailyRecordRepository: DailyRecordAnalysisPort;
  patientMasterRepository: PatientMasterWritePort;
  auditPort: Pick<AuditPort, 'writeEvent'>;
  getCurrentUserEmail: () => string;
}

const defaultPatientAnalysisDependencies: PatientAnalysisDependencies = {
  dailyRecordRepository: defaultDailyRecordAnalysisPort,
  patientMasterRepository: defaultPatientMasterWritePort,
  auditPort: defaultAuditPort,
  getCurrentUserEmail,
};

export const usePatientAnalysis = (dependencies?: Partial<PatientAnalysisDependencies>) => {
  const resolvedDependencies = useMemo(
    () => ({ ...defaultPatientAnalysisDependencies, ...dependencies }),
    [dependencies]
  );
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isMigrating, setIsMigrating] = useState(false);
  const [isHarmonizing, setIsHarmonizing] = useState(false);
  const [isStale, setIsStale] = useState(false);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [migrationResult, setMigrationResult] = useState<MigrationResult | null>(null);
  const analysisRef = useRef<AnalysisResult | null>(null);
  const isAnalyzingRef = useRef(false);
  const invalidated = useRef(false);
  const ownSave = useRef<string | undefined>(undefined);
  const [historyError, setHistoryError] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleStoreChanged = (event: Event) => {
      const detail = (event as CustomEvent<DailyRecordStoreChangedEventDetail>).detail;
      if (
        ownSave.current &&
        detail?.operation === 'save' &&
        detail.dates?.length === 1 &&
        detail.dates[0] === ownSave.current
      ) {
        ownSave.current = undefined;
        return;
      }
      if (!isAnalyzingRef.current && !analysisRef.current) return;
      invalidated.current = true;
      setIsStale(true);
      setMigrationResult(null);
    };

    window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
    return () => window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
  }, []);

  const resolveConflict = useCallback(
    async (rut: string, correctName: string, harmonizeHistory: boolean = false) => {
      if (invalidated.current || isHarmonizing || isAnalyzing || isMigrating || historyError)
        return;
      setMigrationResult(null);
      setIsHarmonizing(harmonizeHistory);
      const repository = resolvedDependencies.dailyRecordRepository;
      const dailyRecordRepository: DailyRecordAnalysisPort = {
        ...repository,
        updatePartial: async (...args) => {
          ownSave.current = args[0];
          try {
            return await repository.updatePartial(...args);
          } finally {
            ownSave.current = undefined;
          }
        },
      };
      try {
        const outcome = await executeResolvePatientConflict({
          analysis,
          rut,
          correctName,
          harmonizeHistory,
          dailyRecordRepository,
          auditPort: resolvedDependencies.auditPort,
          currentUserEmail: resolvedDependencies.getCurrentUserEmail(),
        });

        if (outcome.status === 'failed') setHistoryError(true);
        if (outcome.data) {
          setAnalysis(outcome.data);
          analysisRef.current = outcome.data;
        }
      } finally {
        setIsHarmonizing(false);
      }
    },
    [analysis, resolvedDependencies, isHarmonizing, isAnalyzing, isMigrating, historyError]
  );

  const runAnalysis = useCallback(async () => {
    if (isHarmonizing || isMigrating || isAnalyzingRef.current) return;
    setHistoryError(false);
    setIsAnalyzing(true);
    isAnalyzingRef.current = true;
    invalidated.current = false;
    setIsStale(false);
    setAnalysis(null);
    analysisRef.current = null;
    setMigrationResult(null);

    try {
      const outcome = await executeAnalyzePatients({
        dailyRecordRepository: resolvedDependencies.dailyRecordRepository,
      });
      if (outcome.status === 'failed') {
        setHistoryError(true);
        patientAnalysisLogger.error(
          'Analysis failed',
          new Error(resolveApplicationOutcomeMessage(outcome, 'Analysis failed'))
        );
      }
      setAnalysis(outcome.data);
      analysisRef.current = outcome.data;
    } finally {
      isAnalyzingRef.current = false;
      setIsAnalyzing(false);
    }
  }, [resolvedDependencies, isHarmonizing, isMigrating]);

  const runMigration = useCallback(async () => {
    if (
      invalidated.current ||
      isAnalyzingRef.current ||
      analysisRef.current !== analysis ||
      historyError ||
      isHarmonizing ||
      isMigrating ||
      !analysis ||
      analysis.validPatients.length === 0
    )
      return;

    setMigrationResult(null);
    setIsMigrating(true);
    try {
      const outcome = await executeMigratePatients({
        analysis,
        patientMasterRepository: resolvedDependencies.patientMasterRepository,
      });
      if (outcome.status === 'failed') {
        patientAnalysisLogger.error(
          'Migration failed',
          new Error(resolveApplicationOutcomeMessage(outcome, 'Migration failed'))
        );
      }
      if (!invalidated.current) setMigrationResult(outcome);
    } finally {
      setIsMigrating(false);
    }
  }, [analysis, resolvedDependencies, historyError, isHarmonizing, isMigrating]);

  return {
    isAnalyzing,
    isMigrating,
    isHarmonizing,
    historyError,
    isStale,
    analysis,
    migrationResult,
    runAnalysis,
    runMigration,
    resolveConflict,
  };
};
