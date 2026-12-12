import { ClipboardList, FileText, ShieldCheck } from 'lucide-react';
import type { PatientData } from '@/types/domain/patient';
import type { CustomMark } from '@/features/census/components/imaging-request/imagingRequestPdfService';
import type { ActiveTextMark, DocumentOption, DocumentTypeOption, MarkTool } from './types';

interface ImagingCanvasPoint {
  x: number;
  y: number;
}

interface ImagingCanvasIntent {
  nextMark?: CustomMark;
  nextActiveText: ActiveTextMark | null;
}

export const IMAGING_DOCUMENT_OPTIONS: DocumentTypeOption[] = [
  { id: 'solicitud', title: 'Solicitud', icon: FileText },
  { id: 'encuesta', title: 'Encuesta de contraste', icon: ClipboardList },
  {
    id: 'consentimiento',
    title: 'Consentimiento informado',
    icon: ShieldCheck,
  },
];

// Clearing the field is intentional. Only an untouched order inherits the census or CIE-10.
export const buildImagingFormPatient = (patient: PatientData, diagnosis?: string): PatientData =>
  diagnosis === undefined ? patient : { ...patient, pathology: diagnosis, cie10Description: '' };

export const resolveImagingCanvasIntent = (
  selectedDoc: DocumentOption,
  toolMode: MarkTool,
  point: ImagingCanvasPoint
): ImagingCanvasIntent => {
  if (!toolMode || !['solicitud', 'encuesta', 'consentimiento'].includes(selectedDoc)) {
    return { nextActiveText: null };
  }

  if (toolMode === 'cross') {
    return {
      nextMark: { x: point.x, y: point.y },
      nextActiveText: null,
    };
  }

  return {
    nextActiveText: { x: point.x, y: point.y, text: '' },
  };
};
