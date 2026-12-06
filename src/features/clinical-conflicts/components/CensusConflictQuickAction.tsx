import React from 'react';
import { useAuth } from '@/context/AuthContext';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { ClinicalConflictCenterButton } from '@/features/clinical-conflicts/components/ClinicalConflictCenterButton';
import { ClinicalConflictCenterControl } from '@/features/clinical-conflicts/components/ClinicalConflictCenterControl';
import { canManageClinicalConflictCenter } from '@/shared/access/operationalAccessPolicy';

/** Admin-only entrypoint for HHR/Firestore version conflicts in the census options menu. */
export const CensusConflictQuickAction: React.FC = () => {
  const { role } = useAuth();
  const record = useDailyRecordRecord();

  if (!canManageClinicalConflictCenter(role)) return null;
  if (!record?.date) {
    return (
      <ClinicalConflictCenterButton
        disabled
        snapshotCount={0}
        requiresAttention={false}
        testId="conflict-versions-loading"
        label="Conflictos HHR"
      />
    );
  }

  return (
    <ClinicalConflictCenterControl
      date={record.date}
      scope="census"
      currentRecord={record}
      buttonTestId="conflict-versions-button"
      buttonLabel="Conflictos HHR"
    />
  );
};
