import { CLINICAL_TIME_ZONE } from '@/utils/clinicalTimeZone';

export const formatClinicalDocumentDateTime = (isoString?: string): string => {
  if (!isoString) return '—';
  const value = new Date(isoString);
  return Number.isNaN(value.getTime())
    ? isoString
    : value.toLocaleString('es-CL', {
        timeZone: CLINICAL_TIME_ZONE,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
};

export const formatClinicalDocumentDate = (iso: string): string => {
  const parts = iso.split('-');
  return parts.length === 3 ? parts.reverse().join('/') : iso;
};

/** El editor y la impresión usan la misma fecha local, incluso si solo se indicó la hora. */
export const formatClinicalUpdateStamp = (date?: string, time?: string): string =>
  [date && formatClinicalDocumentDate(date), time].filter(Boolean).join(', ');
