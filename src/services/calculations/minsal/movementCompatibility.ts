export interface ReportingMovementSnapshot {
  clinicalEpisodeId?: string;
  rut?: string;
  specialty?: string;
  admissionDate?: string;
  diagnosis?: string;
  originalData?: {
    specialty?: string;
    admissionDate?: string;
    pathology?: string;
  };
}

export const resolveTraceabilityDiagnosis = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const diagnosis = value.trim();
  return diagnosis || undefined;
};

export const normalizeMovementReportingSnapshot = <T extends ReportingMovementSnapshot>(
  movement: T
): T & {
  specialty?: string;
  admissionDate?: string;
  diagnosis?: string;
} => ({
  ...movement,
  specialty: movement?.specialty || movement?.originalData?.specialty,
  admissionDate: movement?.admissionDate || movement?.originalData?.admissionDate,
  diagnosis: resolveTraceabilityDiagnosis(movement?.diagnosis || movement?.originalData?.pathology),
});
