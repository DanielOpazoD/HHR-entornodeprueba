/**
 * Client-side wrappers for the three callable Cloud Functions exposed by
 * `prescriptionAccessFunctions.js`. Lives in the feature so UI components
 * never have to know about the Firebase Functions plumbing.
 */

import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import type { FunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import { invokeSantiagoCallable } from '@/services/firebase-runtime/santiagoCallableRouter';
import type {
  PrescriptionAssignmentScope,
  PrescriptionType,
  ReadonlyPrescriptionRecord,
} from '@/features/prescriptions/types/prescriptionTypes';

interface ValidatePinPayload {
  pin: string;
}

interface ValidatePinResult {
  valid: true;
}

export interface PrescriptionUploadPatientOption {
  key: string;
  bedId: string;
  patientName: string;
  patientRut: string;
  patientIdentityToken?: string;
  patientStatus?: 'active' | 'discharge' | 'transfer';
}

interface ListPatientOptionsPayload {
  /** Required when no authenticated clinician role is available (QR flow). */
  pin?: string;
  /** ISO yyyy-mm-dd. Defaults server-side to today when omitted. */
  date?: string;
}

interface ListPatientOptionsResult {
  date: string;
  sourceDate?: string;
  isFallbackFromPreviousDay?: boolean;
  patientOptions: PrescriptionUploadPatientOption[];
}

interface ListReadonlyRecordsPayload {
  /** Required when no authenticated clinician role is available (QR flow). */
  pin?: string;
  /** ISO yyyy-mm-dd. Upload viewer supports today and yesterday. */
  date: string;
}

interface ListReadonlyRecordsResult {
  date: string;
  records: ReadonlyPrescriptionRecord[];
}

interface SubmitPrescriptionPayload {
  /** Required when no authenticated clinician role is available (QR flow). */
  pin?: string;
  prescriptionType: PrescriptionType;
  assignmentScope?: PrescriptionAssignmentScope;
  bedId?: string;
  patientOptionKey?: string;
  patientIdentityToken?: string;
  patientName?: string;
  patientRut?: string;
  notes?: string;
  fullImageBase64: string;
  thumbnailBase64: string;
  fullImageWidth: number;
  fullImageHeight: number;
  uploaderDisplayName?: string;
}

export interface SubmitPrescriptionResult {
  id: string;
  expiresAt: string;
}

interface SetPinPayload {
  newPin: string;
}

const buildService = (
  functionsRuntime: Pick<FunctionsRuntime, 'getFunctions'> &
    Partial<Pick<FunctionsRuntime, 'getRegionalFunctions'>> = defaultFunctionsRuntime
) => {
  const call = <Input, Output>(name: string, payload: Input): Promise<Output> =>
    invokeSantiagoCallable<Input, Output>(payload, {
      name: `${name}Santiago`,
      runtime: functionsRuntime,
    });

  return {
    validatePrescriptionAccessPin(payload: ValidatePinPayload): Promise<ValidatePinResult> {
      return call<ValidatePinPayload, ValidatePinResult>('validatePrescriptionAccessPin', payload);
    },

    listPrescriptionUploadPatientOptions(
      payload: ListPatientOptionsPayload
    ): Promise<ListPatientOptionsResult> {
      return call<ListPatientOptionsPayload, ListPatientOptionsResult>(
        'listPrescriptionUploadPatientOptions',
        payload
      );
    },

    listPrescriptionUploadReadonlyRecords(
      payload: ListReadonlyRecordsPayload
    ): Promise<ListReadonlyRecordsResult> {
      return call<ListReadonlyRecordsPayload, ListReadonlyRecordsResult>(
        'listPrescriptionUploadReadonlyRecords',
        payload
      );
    },

    submitPrescriptionPhoto(payload: SubmitPrescriptionPayload): Promise<SubmitPrescriptionResult> {
      return call<SubmitPrescriptionPayload, SubmitPrescriptionResult>(
        'submitPrescriptionPhoto',
        payload
      );
    },

    setPrescriptionAccessPin(payload: SetPinPayload): Promise<{ ok: true }> {
      return call<SetPinPayload, { ok: true }>('setPrescriptionAccessPin', payload);
    },
  };
};

const defaultService = buildService();
export const validatePrescriptionAccessPin = defaultService.validatePrescriptionAccessPin;
export const listPrescriptionUploadPatientOptions =
  defaultService.listPrescriptionUploadPatientOptions;
export const listPrescriptionUploadReadonlyRecords =
  defaultService.listPrescriptionUploadReadonlyRecords;
export const submitPrescriptionPhoto = defaultService.submitPrescriptionPhoto;
export const setPrescriptionAccessPin = defaultService.setPrescriptionAccessPin;
