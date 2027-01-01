import {
  emptyClinicalFormPreferences,
  getClinicalFormPreferencesStorageKey,
  parseClinicalFormPreferences,
  serializeClinicalFormPreferences,
  type ClinicalFormPreferences,
} from '../domain/forms/clinicalFormPreferences';
import type { ClinicalFormDefinition } from '../domain/forms/clinicalFormTypes';

export const loadClinicalFormPreferences = (
  form: ClinicalFormDefinition
): ClinicalFormPreferences => {
  try {
    const saved = localStorage.getItem(getClinicalFormPreferencesStorageKey(form));
    return saved ? parseClinicalFormPreferences(saved, form) : emptyClinicalFormPreferences(form);
  } catch {
    return emptyClinicalFormPreferences(form);
  }
};

export const saveClinicalFormPreferences = (
  form: ClinicalFormDefinition,
  preferences: ClinicalFormPreferences
): boolean => {
  try {
    localStorage.setItem(
      getClinicalFormPreferencesStorageKey(form),
      serializeClinicalFormPreferences(preferences)
    );
    return true;
  } catch {
    return false;
  }
};
