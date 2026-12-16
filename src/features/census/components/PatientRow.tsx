import React, { Suspense } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { resolvePatientRowModalMountState } from '@/features/census/controllers/patientRowModalRenderController';

import { buildOccupiedPatientRowIndicators } from '../controllers/patientRowIndicatorsController';
import { PatientSubRowView } from './patient-row/PatientSubRowView';
import { PatientMainRowView } from './patient-row/PatientMainRowView';
import { usePatientRowModel } from './patient-row/usePatientRowModel';
import type { PatientRowProps } from './patient-row/patientRowContracts';

const LazyPatientRowModals = lazyWithRetry(() =>
  import('./patient-row/PatientRowModals').then(module => ({
    default: module.PatientRowModals,
  }))
);

const PatientRowComponent: React.FC<PatientRowProps> = props => {
  const {
    bed,
    data,
    currentDateString,
    isSubRow = false,
    wasDischargedSameDay,
    isPendingClear = false,
    clinicalDocumentCount,
  } = props;
  const { firstSeenDate, admissionDate, admissionTime } = data ?? {};
  const hasClinicalDocument = (clinicalDocumentCount ?? 0) > 0;
  const indicators = React.useMemo(
    () =>
      buildOccupiedPatientRowIndicators({
        isSubRow,
        currentDateString,
        firstSeenDate,
        admissionDate,
        admissionTime,
        hasClinicalDocument,
        wasDischargedSameDay,
      }),
    [
      isSubRow,
      currentDateString,
      firstSeenDate,
      admissionDate,
      admissionTime,
      hasClinicalDocument,
      wasDischargedSameDay,
    ]
  );
  const modelInput = React.useMemo(
    () => ({
      ...props,
      accessProfile: props.accessProfile ?? 'default',
      indicators,
    }),
    [props, indicators]
  );
  const bindings = usePatientRowModel(modelInput);

  // EARLY RETURN ONLY AFTER ALL HOOKS
  if (!data) return null;

  const openModals = resolvePatientRowModalMountState(bindings.modalsProps);

  return (
    <>
      {isSubRow ? (
        <PatientSubRowView
          {...bindings.subRowProps}
          parentBedId={bed.id}
          isPendingClear={isPendingClear}
        />
      ) : (
        <PatientMainRowView
          {...bindings.mainRowProps}
          isPendingClear={isPendingClear}
          clinicalDocumentCount={clinicalDocumentCount}
        />
      )}

      {openModals ? (
        <Suspense fallback={null}>
          <LazyPatientRowModals {...bindings.modalsProps} />
        </Suspense>
      ) : null}
    </>
  );
};

export const PatientRow = React.memo(PatientRowComponent);
