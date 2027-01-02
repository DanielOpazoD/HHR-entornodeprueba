import React, { type ComponentProps } from 'react';
import { CensusView, type CensusMedicalHandoffActionContext } from '@/features/census/census-view';
import { MedicalHandoffSpreadsheetAction } from '@/features/handoff/components/MedicalHandoffSpreadsheetAction';

type CensusRouteViewProps = Omit<
  ComponentProps<typeof CensusView>,
  'renderMedicalHandoffAction'
> & {
  canOpenMedicalHandoffSpreadsheet?: boolean;
};

const renderMedicalHandoffAction = (context: CensusMedicalHandoffActionContext) => (
  <MedicalHandoffSpreadsheetAction {...context} />
);

/** Composes cross-feature actions at the route boundary, outside the census feature. */
export const CensusRouteView: React.FC<CensusRouteViewProps> = ({
  canOpenMedicalHandoffSpreadsheet = false,
  ...censusProps
}) => (
  <CensusView
    {...censusProps}
    renderMedicalHandoffAction={
      canOpenMedicalHandoffSpreadsheet ? renderMedicalHandoffAction : undefined
    }
  />
);
