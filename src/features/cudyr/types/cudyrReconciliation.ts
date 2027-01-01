export type CudyrComparisonStatus =
  | 'compatible'
  | 'category_difference'
  | 'date_review'
  | 'identity_review'
  | 'no_hhr_candidate'
  | 'no_hhr_result'
  | 'hhr_only';
export interface CudyrComparisonItem {
  key: string;
  source: string;
  sourceRow?: number;
  sourceDate: string;
  sourceValue: string;
  patientName: string;
  document: string;
  status: CudyrComparisonStatus;
  reason: string;
  candidateKeys: string[];
}
