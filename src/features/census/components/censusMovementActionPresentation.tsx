import { Ban, FileText, Pencil, Repeat2, RotateCcw, Trash2, type LucideIcon } from 'lucide-react';
import type { CensusMovementActionKind } from '@/features/census/types/censusMovementActionTypes';

export const MOVEMENT_ACTION_BUTTON_CLASS =
  'census-movement-action inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700';

const ACTION_ICONS = {
  undo: RotateCcw,
  viewDocuments: FileText,
  edit: Pencil,
  delete: Trash2,
  convert: Repeat2,
  invalid: Ban,
} satisfies Record<CensusMovementActionKind, LucideIcon>;

export const renderCensusMovementActionIcon = (kind: CensusMovementActionKind) => {
  const Icon = ACTION_ICONS[kind];
  const toneClass = kind === 'delete' || kind === 'invalid' ? 'text-red-500' : 'text-slate-400';
  return <Icon size={13} className={`shrink-0 ${toneClass}`} aria-hidden="true" />;
};
