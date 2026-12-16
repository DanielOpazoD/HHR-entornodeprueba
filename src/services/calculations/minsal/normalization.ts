/**
 * Text and Label normalization for MINSAL stats
 */
import { removeAccents } from '@/utils/stringUtils';

const gynObstetricNames = new Set([
  'obstetricia',
  'ginecología',
  'ginecologia',
  'obstetricia y ginecología',
  'ginecología y obstetricia',
]);

export function normalizeSpecialty(specialty: string | undefined): string {
  const normalized = specialty?.trim() || 'Sin Especialidad';
  return gynObstetricNames.has(normalized.toLowerCase()) ? 'Ginecobstetricia' : normalized;
}

export const normalizeEvacuationMethodLabel = (value?: string): string =>
  removeAccents((value || '').trim().toLowerCase());

export const isFachEvacuationMethod = (value?: string): boolean => {
  const normalized = normalizeEvacuationMethodLabel(value);
  return normalized === 'fach' || normalized === 'avion fach';
};
