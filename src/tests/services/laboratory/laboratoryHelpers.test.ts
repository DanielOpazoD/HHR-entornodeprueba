import { describe, expect, it } from 'vitest';
import { buildLabPdfFilename } from '@/features/laboratory/services/syslabPdfBundleService';
import {
  SYSLAB_LINK_LIFETIME_MS,
  SYSLAB_LIST_REUSE_MS,
  SYSLAB_LIST_RETENTION_MS,
} from '@/features/laboratory/services/syslabLinkPolicy';
import type { SyslabExamItem } from '@/types/domain/labExamTypes';

const exam = (date: string, patientName = 'Mopéf José Pérez Soto'): SyslabExamItem => ({
  id: date,
  link: `https://syslab.test/${date}`,
  date,
  time: '08:30',
  patientName,
  origin: 'HHR',
  exams: ['Hemograma'],
});

describe('laboratory PDF filename', () => {
  it('uses a single normalized date, patient name and RUT', () => {
    expect(buildLabPdfFilename([exam('24/08/2026')], '10.000.115-2')).toBe(
      'Laboratorio HHR 24-08-2026, Mopéf José Pérez Soto, 10.000.115-2.pdf'
    );
  });

  it('uses the chronological range for a multi-report summary', () => {
    expect(buildLabPdfFilename([exam('24-08-2026'), exam('2026-08-17')], '10.000.115-2')).toBe(
      'Laboratorio HHR 17-08-2026 a 24-08-2026, Mopéf José Pérez Soto, 10.000.115-2.pdf'
    );
  });

  it('sanitizes path separators without removing accents or identifiers', () => {
    expect(buildLabPdfFilename([exam('24/08/2026', 'Ana / Pérez')], '12/34')).toBe(
      'Laboratorio HHR 24-08-2026, Ana - Pérez, 12-34.pdf'
    );
  });
});

describe('Syslab link policy', () => {
  it('renews a list before its links expire, with a margin for the report reads', () => {
    expect(SYSLAB_LIST_REUSE_MS).toBeLessThanOrEqual(SYSLAB_LINK_LIFETIME_MS - 60_000);
  });

  it('keeps a list at least as long as it may be reused', () => {
    expect(SYSLAB_LIST_RETENTION_MS).toBeGreaterThanOrEqual(SYSLAB_LIST_REUSE_MS);
  });
});
