import type { PatientData } from '@/types/domain/patient';
import type { LucideIcon } from 'lucide-react';

export type DocumentOption = 'solicitud' | 'encuesta' | 'consentimiento';

export type MarkTool = 'cross' | 'text' | null;

export type EditableField = 'diagnostico' | 'medicoTratante';

export interface ImagingRequestDialogProps {
  isOpen: boolean;
  onClose: () => void;
  patient: PatientData;
}

export interface DocumentTypeOption {
  id: DocumentOption;
  title: string;
  icon: LucideIcon;
}

export interface ActiveTextMark {
  x: number;
  y: number;
  text: string;
}
