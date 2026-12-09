import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import type { FunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import { invokeSantiagoCallable } from '@/services/firebase-runtime/santiagoCallableRouter';

export interface QrDocumentPatientOption {
  key: string;
  bedId: string;
  patientName: string;
  patientRut: string;
  patientIdentityToken?: string;
  patientStatus?: 'active' | 'discharge' | 'transfer';
}

export interface QrDocumentPatientOptionsResult {
  date: string;
  sourceDate?: string;
  isFallbackFromPreviousDay?: boolean;
  patientOptions: QrDocumentPatientOption[];
}

interface QrDocumentAccessServiceDeps {
  functionsRuntime?: Pick<FunctionsRuntime, 'getFunctions'> &
    Partial<Pick<FunctionsRuntime, 'getRegionalFunctions'>>;
}

export const createQrDocumentAccessService = (deps: QrDocumentAccessServiceDeps = {}) => {
  const functionsRuntime = deps.functionsRuntime ?? defaultFunctionsRuntime;
  return {
    listPatientOptionsWithPrescriptionPin(pin: string): Promise<QrDocumentPatientOptionsResult> {
      return invokeSantiagoCallable<{ pin: string; date: string }, QrDocumentPatientOptionsResult>(
        { pin, date: getClinicalCalendarDateISO() },
        {
          name: 'listPrescriptionUploadPatientOptionsSantiago',
          runtime: functionsRuntime,
        }
      );
    },
  };
};

export const { listPatientOptionsWithPrescriptionPin } = createQrDocumentAccessService();
