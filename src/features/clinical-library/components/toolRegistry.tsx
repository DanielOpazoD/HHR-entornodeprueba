import React from 'react';
import { Calculator, FileText, ListChecks, Mail, Pill, Syringe, PlaneTakeoff } from 'lucide-react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import type { LibraryToolId } from '../domain/libraryCatalogTypes';
import type { ToolComponentProps } from './tools/ToolFrame';

export const loadMedifTool = () => import('./tools/MedifTool');
export const loadPharmacyTool = () => import('./tools/pharmacy/PharmacyActTool');
export const loadCnafSheetTool = () => import('./tools/CnafSheetTool');
export const loadGlycemiaLogTool = () => import('./tools/GlycemiaLogTool');

const MedifTool = lazyWithRetry(() =>
  loadMedifTool().then(module => ({ default: module.MedifTool }))
);
const PharmacyReturnTool = lazyWithRetry(() =>
  loadPharmacyTool().then(module => ({ default: module.PharmacyReturnTool }))
);
const PharmacyDisposalTool = lazyWithRetry(() =>
  loadPharmacyTool().then(module => ({ default: module.PharmacyDisposalTool }))
);
const TransferCoverTool = lazyWithRetry(() =>
  import('./tools/TransferCoverTool').then(module => ({ default: module.TransferCoverTool }))
);
const CriticalMedicationsTool = lazyWithRetry(() =>
  import('./tools/CriticalMedicationsTool').then(module => ({
    default: module.CriticalMedicationsTool,
  }))
);
const InfusionCalculatorTool = lazyWithRetry(() =>
  import('./tools/InfusionCalculatorTool').then(module => ({
    default: module.InfusionCalculatorTool,
  }))
);
const DosingCalculatorTool = lazyWithRetry(() =>
  import('./tools/DosingCalculatorTool').then(module => ({
    default: module.DosingCalculatorTool,
  }))
);
const ScoresTool = lazyWithRetry(() =>
  import('./tools/ScoresTool').then(module => ({ default: module.ScoresTool }))
);

interface ToolRegistration {
  icon: React.ReactNode;
  Component: React.ComponentType<ToolComponentProps>;
}

/** Única tabla que conecta el id del catálogo con su icono y su componente. */
export const TOOL_REGISTRY: Readonly<Record<LibraryToolId, ToolRegistration>> = {
  medif: { icon: <PlaneTakeoff size={16} aria-hidden="true" />, Component: MedifTool },
  'transfer-cover': { icon: <Mail size={16} aria-hidden="true" />, Component: TransferCoverTool },
  'critical-medications': {
    icon: <Pill size={16} aria-hidden="true" />,
    Component: CriticalMedicationsTool,
  },
  infusion: { icon: <Syringe size={16} aria-hidden="true" />, Component: InfusionCalculatorTool },
  dosing: { icon: <Calculator size={16} aria-hidden="true" />, Component: DosingCalculatorTool },
  scores: { icon: <ListChecks size={16} aria-hidden="true" />, Component: ScoresTool },
  'registro-cnaf': {
    icon: <FileText size={16} aria-hidden="true" />,
    Component: lazyWithRetry(() =>
      loadCnafSheetTool().then(module => ({ default: module.CnafSheetTool }))
    ),
  },
  'registro-glicemia': {
    icon: <FileText size={16} aria-hidden="true" />,
    Component: lazyWithRetry(() =>
      loadGlycemiaLogTool().then(module => ({ default: module.GlycemiaLogTool }))
    ),
  },
  'pharmacy-return': { icon: <Pill size={16} aria-hidden="true" />, Component: PharmacyReturnTool },
  'pharmacy-disposal': {
    icon: <Pill size={16} aria-hidden="true" />,
    Component: PharmacyDisposalTool,
  },
};
