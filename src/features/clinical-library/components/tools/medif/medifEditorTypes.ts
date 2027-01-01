import type React from 'react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import type { MedifValues } from '../../../domain/medifDraft';
import type { MedifPreferences } from '../../../domain/medifPreferences';

export interface MedifEditorPatient {
  key: string;
  label: string;
  values: MedifValues;
  sourceLabel: string;
}

export interface MedifEditorProps {
  patients: ReadonlyArray<MedifEditorPatient>;
  documentTitle?: string;
  onBack: () => void;
  onClose: () => void;
  onMinimize?: () => void;
  onGeneratePdf: (
    values: MedifValues,
    preferences: MedifPreferences,
    mode: 'print' | 'editable',
    signal?: AbortSignal
  ) => Promise<void>;
  onPrintPdf?: (
    values: MedifValues,
    preferences: MedifPreferences,
    signal?: AbortSignal
  ) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  exportContext?: string;
  exportFields?: React.ReactNode;
  exportBlocked?: boolean;
  exportDirty?: boolean;
}

export const MEDIF_SECONDARY_BUTTON = buttonClassName('outline', 'sm');
