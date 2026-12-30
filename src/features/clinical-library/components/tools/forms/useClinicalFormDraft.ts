import { useEffect, useRef, useState } from 'react';
import { formAgeAt } from '../../../domain/forms/clinicalFormDates';
import { getClinicalForm } from '../../../domain/forms/clinicalFormCatalog';
import {
  hasClinicalFormData,
  importClinicalFormDraft,
  setClinicalFormValue,
  projectedClinicalFormValues,
  storedClinicalFormValues,
  storedClinicalFormVariableId,
} from '../../../domain/forms/clinicalFormDraft';
import { mergeEmptyFormValues } from '../../../domain/forms/clinicalFormPatient';
import type {
  ClinicalFormId,
  ClinicalFormPatientOption,
  ClinicalFormValue,
  ClinicalFormValues,
} from '../../../domain/forms/clinicalFormTypes';
import { CLINICAL_TOOL_DRAFT_MAX_BYTES, readBoundedToolJsonFile } from '../toolDraftFiles';
import { useToolDirtyGuard } from '../useToolDirtyGuard';

interface Replacement {
  values: ClinicalFormValues;
  source: ClinicalFormPatientOption | null;
  formId?: ClinicalFormId;
}

const iraAge = (source: ClinicalFormPatientOption): ClinicalFormValues => {
  const birth = String(source.values.paciente_fecha_nacimiento ?? '');
  const age = birth
    ? formAgeAt(birth, source.context.recordDate)
    : String(source.values.paciente_edad_texto ?? '');
  const match = /^(\d{1,3})\s*(años?|mes(?:es)?|d[ií]as?)$/i.exec(age.trim());
  if (!match?.[1] || !match[2]) return {};
  const unit = match[2].toLowerCase()[0];
  const part = unit === 'a' ? 'anios' : unit === 'm' ? 'meses' : 'dias';
  return { [`ira_paciente_edad_${part}`]: match[1] };
};

const censusContextValues = (source: ClinicalFormPatientOption): ClinicalFormValues => ({
  ...source.values,
  ...iraAge(source),
  ira_procedencia_unidad: 'Hospitalizados',
  imagen_procedencia: 'hospitalizado',
  contraste_procedencia: 'hospitalizado',
  laboratorio_procedencia: 'hospitalizado',
  transfusion_procedencia: source.context.isUpc ? 'upc' : 'hospitalizado',
  vdrl_procedencia: 'Hospital Hanga Roa · Hospitalizados',
  serologia_procedencia: 'Hospital Hanga Roa · Hospitalizados',
  establecimiento_nombre: 'Hospital Hanga Roa',
  tbc_unidad: 'Hospitalizados',
});

export const useClinicalFormDraft = (
  formId: ClinicalFormId,
  patients: ReadonlyArray<ClinicalFormPatientOption>,
  onFormChange: (id: ClinicalFormId) => void,
  onDirtyChange?: (dirty: boolean) => void,
  isFormAllowed: (id: ClinicalFormId) => boolean = () => true
) => {
  const form = getClinicalForm(formId);
  const [storedValues, setValues] = useState<ClinicalFormValues>({});
  const valuesRef = useRef(storedValues);
  const values = projectedClinicalFormValues(formId, storedValues);
  const [source, setSource] = useState<ClinicalFormPatientOption | null>(null);
  const [replacement, setReplacement] = useState<Replacement | null>(null);
  const [notice, setNotice] = useState('');
  const importSequence = useRef(0);
  const isFormAllowedRef = useRef(isFormAllowed);
  const dirty = hasClinicalFormData(storedValues);
  const currentSource = source
    ? patients.find(
        patient =>
          patient.key === source.key && patient.context.identity === source.context.identity
      )
    : null;
  const sourceMissing = Boolean(source && !currentSource);
  const sourceChanges =
    source && currentSource
      ? [...new Set([...Object.keys(source.values), ...Object.keys(currentSource.values)])]
          .filter(
            id => id !== 'censo_actualizado_en' && source.values[id] !== currentSource.values[id]
          )
          .map(id => ({ id, draft: values[id] ?? null, current: currentSource.values[id] ?? null }))
      : [];
  const sourceChanged = sourceChanges.length > 0;

  useToolDirtyGuard(dirty, onDirtyChange);
  useEffect(() => {
    isFormAllowedRef.current = isFormAllowed;
  }, [isFormAllowed]);
  useEffect(
    () => () => {
      importSequence.current += 1;
    },
    []
  );

  const updateValues = (next: ClinicalFormValues) => {
    valuesRef.current = next;
    setValues(next);
  };
  const replace = (next: Replacement) => {
    if (next.formId && !isFormAllowedRef.current(next.formId)) {
      setReplacement(null);
      setNotice(
        'Este borrador corresponde a un formulario oculto por administración y no se puede importar.'
      );
      return;
    }
    importSequence.current += 1;
    updateValues(storedClinicalFormValues(next.formId ?? formId, next.values));
    setSource(next.source);
    setReplacement(null);
    setNotice('');
    if (next.formId) onFormChange(next.formId);
  };
  const request = (next: Replacement) => {
    if (hasClinicalFormData(valuesRef.current)) setReplacement(next);
    else replace(next);
  };
  const selectPatient = (key: string) => {
    if (form.internalOnly || key === (source?.key ?? '')) return;
    const patient = patients.find(item => item.key === key);
    if (key && !patient) return;
    importSequence.current += 1;
    request({ source: patient ?? null, values: patient ? censusContextValues(patient) : {} });
  };
  const change = (id: string, value: ClinicalFormValue) => {
    importSequence.current += 1;
    updateValues(
      setClinicalFormValue(valuesRef.current, storedClinicalFormVariableId(formId, id), value)
    );
    setNotice('');
  };
  const refresh = () => {
    if (!currentSource) return;
    updateValues(mergeEmptyFormValues(valuesRef.current, censusContextValues(currentSource)));
    setSource(currentSource);
    setNotice('Se completaron los campos vacíos. Se conservaron las respuestas existentes.');
  };
  const mergeValues = (proposed: ClinicalFormValues, message?: string) => {
    updateValues(mergeEmptyFormValues(valuesRef.current, proposed));
    if (message) setNotice(message);
  };
  const keepReviewedSource = () => {
    if (currentSource) setSource(currentSource);
  };
  const importFile = async (file: File) => {
    const sequence = ++importSequence.current;
    try {
      const text = await readBoundedToolJsonFile(file, {
        maxBytes: CLINICAL_TOOL_DRAFT_MAX_BYTES,
        tooLargeMessage: 'El borrador es demasiado grande.',
        readErrorMessage: 'No se pudo leer el archivo de borrador. Vuelve a intentarlo.',
      });
      if (sequence !== importSequence.current) return;
      const imported = importClinicalFormDraft(text);
      if (!isFormAllowedRef.current(imported.formId)) {
        throw new Error(
          'Este borrador corresponde a un formulario oculto por administración y no se puede importar.'
        );
      }
      if (
        imported.formId !== formId &&
        (form.internalOnly || getClinicalForm(imported.formId).internalOnly)
      ) {
        throw new Error('Abre el formulario correspondiente para importar este borrador.');
      }
      setNotice('');
      request({ ...imported, source: null });
    } catch (error) {
      if (sequence === importSequence.current)
        setNotice(error instanceof Error ? error.message : 'No se pudo importar el borrador.');
    }
  };
  return {
    values,
    source,
    replacement,
    dirty,
    notice,
    sourceMissing,
    sourceChanged,
    sourceChanges,
    setNotice,
    selectPatient,
    change,
    refresh,
    mergeValues,
    keepReviewedSource,
    importFile,
    changeForm: (id: ClinicalFormId) => {
      if (id !== formId && !isFormAllowedRef.current(id)) return;
      importSequence.current += 1;
      onFormChange(id);
    },
    cancelReplacement: () => setReplacement(null),
    confirmReplacement: () => {
      if (replacement) replace(replacement);
    },
    detachSource: () => {
      setSource(null);
      setNotice('Borrador manual desvinculado del censo. Revisa sus datos antes de imprimir.');
    },
  };
};
