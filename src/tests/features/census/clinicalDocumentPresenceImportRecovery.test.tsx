// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useClinicalDocumentPresenceByBed } from '@/features/census/hooks/useClinicalDocumentPresenceByBed';
import { createQueryClientTestWrapper } from '@/tests/utils/queryClientTestUtils';
import type { UnifiedBedRow } from '@/features/census/types/censusTableTypes';
import { BedType } from '@/types/domain/beds';

afterEach(() => vi.doUnmock('@/services/repositories/clinicalDocumentStore'));

it('retries the module import on the next query after a transient import failure', async () => {
  vi.doMock('@/services/repositories/clinicalDocumentStore', () => {
    throw new Error('Failed to fetch dynamically imported module');
  });
  const { wrapper, queryClient } = createQueryClientTestWrapper();
  const unifiedRows = [
    {
      kind: 'occupied',
      id: 'row-r1',
      isSubRow: false,
      bed: { id: 'R1', name: 'R1', type: BedType.MEDIA, isCuna: false },
      data: { patientName: 'Paciente', rut: '1-9', admissionDate: '2026-03-05' },
    },
  ] as UnifiedBedRow[];
  const { result } = renderHook(
    () =>
      useClinicalDocumentPresenceByBed({
        unifiedRows,
        enabled: true,
      }),
    { wrapper }
  );
  await waitFor(() => expect(queryClient.getQueryCache().getAll()[0].state.status).toBe('error'));

  vi.doMock('@/services/repositories/clinicalDocumentStore', () => ({
    countClinicalDocuments: vi.fn().mockResolvedValue(1),
  }));
  await queryClient.invalidateQueries({ queryKey: ['clinicalDocuments', 'presenceByBed'] });
  await waitFor(() => expect(result.current.R1).toBe(1));
});
