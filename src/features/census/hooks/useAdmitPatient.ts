import { useCallback } from 'react';
import { useAuth } from '@/context/AuthContext';
import { resolveAuditActor } from '@/context/AuditContext';
import {
  executeAdmitPatientCommand,
  type AdmitPatientCommandDependencies,
  type AdmitPatientInput,
  type AdmitPatientOutcome,
} from '@/features/census/controllers/admitPatientController';

export type AdmitPatientHookInput = Omit<AdmitPatientInput, 'actor'>;

export type AdmitPatientHookFn = (input: AdmitPatientHookInput) => Promise<AdmitPatientOutcome>;

export const useAdmitPatient = (deps?: AdmitPatientCommandDependencies): AdmitPatientHookFn => {
  const { currentUser } = useAuth();

  return useCallback(
    (input: AdmitPatientHookInput) => {
      const actor = resolveAuditActor(currentUser);
      return executeAdmitPatientCommand({ ...input, actor }, deps);
    },
    [currentUser, deps]
  );
};
