/**
 * Server-side entry bundled into `functions/lib/generated/censusEmailRuntime.cjs`
 * for `sendCensusEmailSantiago` (Cloud Functions Gen 2 Santiago).
 */
export { buildCensusMasterBuffer, getCensusMasterFilename } from './censusMasterWorkbook';
export { buildCensusWorkbookPlan } from './censusExcelSheetPlan';
export { normalizeFirestoreDailyRecordDoc } from '../storage/firestore/firestoreRecordNormalizer';
export { reserveCensusEmailDiagnoses } from '../../domain/census/censusEmailDiagnosisPrivacy';
export { generateCensusPassword } from '../../utils/passwordGenerator';
export {
  MIN_EXCEL_SIZE,
  validateExcelBuffer,
  validateExcelFilename,
} from '../../utils/excelValidation';
export {
  CENSUS_DEFAULT_RECIPIENTS,
  buildCensusEmailBody,
  buildCensusEmailSubject,
} from '../../constants/email';
export {
  CensusEmailRequestPayloadSchema,
  CensusEmailResponseSchema,
} from '../../shared/contracts/censusEmail';
export { resolveUpcEmailBlockReason } from '../../shared/census/upcEvaluationPolicy';
export { resolveCensusEmailBlockReason } from '../../shared/census/censusEmailPreflightPolicy';
export { censusMonthBlockReason } from '../../shared/census/censusMonthCoverage';
