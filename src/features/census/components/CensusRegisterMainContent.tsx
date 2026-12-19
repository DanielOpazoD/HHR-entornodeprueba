import React from 'react';
import { SectionErrorBoundary } from '@/components/shared/SectionErrorBoundary';
import { CensusTable } from './CensusTable';
import { UpcClassificationWindowProvider } from './patient-row/UpcClassificationWindowContext';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import type { CensusAttentionFilter } from '@/features/census/controllers/rowAcuityController';

interface CensusRegisterMainContentProps {
  currentDateString: string;
  readOnly: boolean;
  accessProfile: CensusAccessProfile;
  attentionFilter?: CensusAttentionFilter;
  onClearAttentionFilter?: () => void;
  scoresAction?: React.ReactNode;
}

export const CensusRegisterMainContent: React.FC<CensusRegisterMainContentProps> = React.memo(
  function CensusRegisterMainContent({
    currentDateString,
    readOnly,
    accessProfile,
    attentionFilter = 'all',
    onClearAttentionFilter,
    scoresAction,
  }) {
    return (
      <SectionErrorBoundary sectionName="Tabla de Pacientes" fallbackHeight="400px">
        <UpcClassificationWindowProvider currentDateString={currentDateString} readOnly={readOnly}>
          <CensusTable
            currentDateString={currentDateString}
            readOnly={readOnly}
            accessProfile={accessProfile}
            attentionFilter={attentionFilter}
            onClearAttentionFilter={onClearAttentionFilter}
            scoresAction={scoresAction}
          />
        </UpcClassificationWindowProvider>
      </SectionErrorBoundary>
    );
  }
);
