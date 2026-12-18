import React from 'react';
import { Calculator, FileText, ListChecks, Mail, Pill, Syringe, PlaneTakeoff } from 'lucide-react';
import type { LibraryToolId } from '../domain/libraryCatalogTypes';
import type { ToolComponentProps } from './tools/ToolFrame';

export const loadMedifTool = () => import('./tools/MedifTool');
export const loadPharmacyTool = () => import('./tools/pharmacy/PharmacyActTool');
export const loadGlycemiaLogTool = () => import('./tools/GlycemiaLogTool');

const MedifTool = React.lazy(() => loadMedifTool().then(module => ({ default: module.MedifTool })));
const PharmacyReturnTool = React.lazy(() =>
  loadPharmacyTool().then(module => ({ default: module.PharmacyReturnTool }))
);
const PharmacyDisposalTool = React.lazy(() =>
  loadPharmacyTool().then(module => ({ default: module.PharmacyDisposalTool }))
);
const TransferCoverTool = React.lazy(() =>
  import('./tools/TransferCoverTool').then(module => ({ default: module.TransferCoverTool }))
);
const CriticalMedicationsTool = React.lazy(() =>
  import('./tools/CriticalMedicationsTool').then(module => ({
    default: module.CriticalMedicationsTool,
  }))
);
const InfusionCalculatorTool = React.lazy(() =>
  import('./tools/InfusionCalculatorTool').then(module => ({
    default: module.InfusionCalculatorTool,
  }))
);
const DosingCalculatorTool = React.lazy(() =>
  import('./tools/DosingCalculatorTool').then(module => ({
    default: module.DosingCalculatorTool,
  }))
);
const ScoresTool = React.lazy(() =>
  import('./tools/ScoresTool').then(module => ({ default: module.ScoresTool }))
);

interface ToolRegistration {
  icon: React.ReactNode;
  Component: React.ComponentType<ToolComponentProps>;
}

/** Única tabla que conecta el id del catálogo con su icono y su componente. */
export const TOOL_REGISTRY: Readonly<Record<LibraryToolId, ToolRegistration>> = {
  'clinical-checklists': {
    icon: <ListChecks size={16} aria-hidden="true" />,
    Component: React.lazy(() =>
      import('./tools/ClinicalChecklistsTool').then(m => ({ default: m.ClinicalChecklistsTool }))
    ),
  },
  medif: { icon: <PlaneTakeoff size={16} aria-hidden="true" />, Component: MedifTool },
  'transfer-cover': { icon: <Mail size={16} aria-hidden="true" />, Component: TransferCoverTool },
  'critical-medications': {
    icon: <Pill size={16} aria-hidden="true" />,
    Component: CriticalMedicationsTool,
  },
  infusion: { icon: <Syringe size={16} aria-hidden="true" />, Component: InfusionCalculatorTool },
  dosing: { icon: <Calculator size={16} aria-hidden="true" />, Component: DosingCalculatorTool },
  scores: { icon: <ListChecks size={16} aria-hidden="true" />, Component: ScoresTool },
  'registro-glicemia': {
    icon: <FileText size={16} aria-hidden="true" />,
    Component: React.lazy(() =>
      loadGlycemiaLogTool().then(module => ({ default: module.GlycemiaLogTool }))
    ),
  },
  'pharmacy-return': { icon: <Pill size={16} aria-hidden="true" />, Component: PharmacyReturnTool },
  'pharmacy-disposal': {
    icon: <Pill size={16} aria-hidden="true" />,
    Component: PharmacyDisposalTool,
  },
};
