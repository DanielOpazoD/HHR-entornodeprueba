import { useState, useCallback, useMemo, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { searchSyslabExams } from '@/features/laboratory/services/syslabService';
import {
  SYSLAB_LIST_RETENTION_MS,
  SYSLAB_LIST_REUSE_MS,
} from '@/features/laboratory/services/syslabLinkPolicy';
import { queryKeys } from '@/config/queryClient';
import type { LabPatient, SyslabExamItem } from '@/types/domain/labExamTypes';
import {
  buildUniqueLabPatients,
  resolveInitialLabViewerRut,
  resolveLabViewerSearchErrorMessage,
  shouldRetryLabViewerSearchError,
} from '../controllers/labViewerController';
import { resolveLabPatientBirthDateFromPdf } from '../services/labPatientPdfMetadataService';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

interface UseLabViewerQueryParams {
  patients: LabPatient[];
  initialPatientRut?: string;
}

export interface UseLabViewerQueryReturn {
  uniquePatients: LabPatient[];
  selectedPatient: LabPatient | null;
  selectedRut: string;
  isLoading: boolean;
  examList: SyslabExamItem[];
  pdfExam: SyslabExamItem | null;
  error: string | null;
  setError: (value: string | null) => void;
  resetQueryState: () => void;
  selectPatient: (rut: string) => void;
  setSelectedRut: (rut: string) => void;
  search: (rutOverride?: string) => Promise<void>;
  openPdf: (exam: SyslabExamItem) => void;
  closePdf: () => void;
}

export const useLabViewerQuery = ({
  patients,
  initialPatientRut,
}: UseLabViewerQueryParams): UseLabViewerQueryReturn => {
  const queryClient = useQueryClient();
  const [selectedRut, setSelectedRut] = useState(
    resolveInitialLabViewerRut(patients, initialPatientRut)
  );
  const [searchEnabled, setSearchEnabled] = useState(false);
  const [pdfExam, setPdfExam] = useState<SyslabExamItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manualPatientExtra, setManualPatientExtra] = useState<{
    rut: string;
    fullName?: string;
    birthDate?: string;
  } | null>(null);
  const labQueryKey = useMemo(() => queryKeys.laboratory.byPatient(selectedRut), [selectedRut]);

  const examQuery = useQuery({
    queryKey: labQueryKey,
    queryFn: () => searchSyslabExams(selectedRut),
    enabled: searchEnabled && !!selectedRut,
    staleTime: SYSLAB_LIST_REUSE_MS,
    gcTime: SYSLAB_LIST_RETENTION_MS,
    retry: (failureCount, error) => failureCount < 1 && shouldRetryLabViewerSearchError(error),
  });

  const examList = useMemo(
    () => (examQuery.data?.success ? examQuery.data.data : []),
    [examQuery.data]
  );
  const isLoading = examQuery.isFetching;

  if (useChangedOnRender([examQuery.error, examQuery.data])) {
    setError(
      resolveLabViewerSearchErrorMessage({
        queryError: examQuery.error,
        queryData: examQuery.data,
      })
    );
  }

  const uniquePatients = useMemo(() => buildUniqueLabPatients(patients), [patients]);

  const knownPatient = !selectedRut || uniquePatients.some(patient => patient.rut === selectedRut);
  // A patient of the census needs no manual extra data.
  if (knownPatient && manualPatientExtra !== null) setManualPatientExtra(null);
  useEffect(() => {
    if (!selectedRut || uniquePatients.some(patient => patient.rut === selectedRut)) return;

    if (examList.length === 0) {
      return;
    }

    let cancelled = false;

    const hydrateManualPatient = async () => {
      let fullName: string | undefined;
      let birthDate: string | undefined;

      try {
        const { getPatientByRut } = await import('@/services/repositories/PatientMasterRepository');
        if (cancelled) return;
        const master = await getPatientByRut(selectedRut);
        if (cancelled) {
          return;
        }

        fullName = master?.fullName;
        birthDate = master?.birthDate;
      } catch {
        // An unreadable index does not prove absence. Metadata is optional here:
        // deliberately continue with the Syslab PDF enrichment below.
      }

      if (cancelled) return;

      if (!birthDate) {
        birthDate = await resolveLabPatientBirthDateFromPdf(examList);
      }

      if (!cancelled) {
        setManualPatientExtra({
          rut: selectedRut,
          fullName,
          birthDate,
        });
      }
    };

    hydrateManualPatient();

    return () => {
      cancelled = true;
    };
  }, [selectedRut, examList, uniquePatients]);

  const selectedPatient = useMemo(() => {
    const patientFromBed = uniquePatients.find(patient => patient.rut === selectedRut);
    if (patientFromBed) {
      return patientFromBed;
    }

    if (selectedRut && examList.length > 0) {
      const syslabName = examList[0]?.patientName;
      const extra = manualPatientExtra?.rut === selectedRut ? manualPatientExtra : null;
      return {
        bedId: '',
        label: extra?.fullName || syslabName || selectedRut,
        patientName: extra?.fullName || syslabName || '',
        rut: selectedRut,
        birthDate: extra?.birthDate,
      } satisfies LabPatient;
    }

    return null;
  }, [selectedRut, uniquePatients, examList, manualPatientExtra]);

  const resetQueryState = useCallback(() => {
    setSearchEnabled(false);
    setPdfExam(null);
    setError(null);
  }, []);

  const selectPatient = useCallback(
    (rut: string) => {
      setSelectedRut(rut);
      resetQueryState();
    },
    [resetQueryState]
  );

  const search = useCallback(
    async (rutOverride?: string) => {
      const targetRut = typeof rutOverride === 'string' ? rutOverride.trim() : selectedRut;
      if (!targetRut) {
        return;
      }
      if (typeof rutOverride === 'string' && targetRut !== selectedRut) {
        setSelectedRut(targetRut);
      }

      setError(null);
      setPdfExam(null);
      setSearchEnabled(true);
      await queryClient.invalidateQueries({ queryKey: queryKeys.laboratory.byPatient(targetRut) });
    },
    [selectedRut, queryClient]
  );

  const openPdf = useCallback((exam: SyslabExamItem) => setPdfExam(exam), []);
  const closePdf = useCallback(() => setPdfExam(null), []);

  return {
    uniquePatients,
    selectedPatient,
    selectedRut,
    isLoading,
    examList,
    pdfExam,
    error,
    setError,
    resetQueryState,
    selectPatient,
    setSelectedRut,
    search,
    openPdf,
    closePdf,
  };
};
