// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StatisticalDischargeProvenanceBadge } from '@/features/census/components/StatisticalDischargeProvenanceBadge';
import type { RayenHospitalizationReportResult } from '@/features/rayen-import/census-status';
import { CensusTestHarness, createCensusTestUIValue } from '@/tests/support/censusTestHarness';

const notifications = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const downloadReport = vi.hoisted(() =>
  vi.fn<(episodeId: string) => Promise<RayenHospitalizationReportResult>>()
);
vi.mock('@/features/rayen-import/census-status', () => ({
  loadRayenHospitalizationBridge: vi.fn(async () => ({
    requestRayenStatisticalDischargeReport: downloadReport,
  })),
}));

describe('statistical discharge download feedback', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows progress during the real request lifecycle, prevents repeat clicks and permits retry', async () => {
    const pending = Promise.withResolvers<RayenHospitalizationReportResult>();
    downloadReport
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ok: true, opened: true });
    render(
      <CensusTestHarness ui={createCensusTestUIValue(notifications)}>
        <StatisticalDischargeProvenanceBadge
          clinicalEpisodeId="900001"
          patientName="Paciente Sintético"
          provenance={{
            source: 'gestion_camas',
            lineageId: 'synthetic-movement',
            syncRunId: 'synthetic-run',
            classifiedAt: '2026-04-03T12:00:00.000Z',
          }}
        />
      </CensusTestHarness>
    );
    fireEvent.click(screen.getByRole('button', { name: /Descargar PDF del egreso/ }));
    const busy = screen.getByRole('button', { name: /Descargando/ });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveTextContent('Egreso');
    fireEvent.click(busy);
    await waitFor(() => expect(downloadReport).toHaveBeenCalledExactlyOnceWith('900001'));

    await act(async () => pending.resolve({ ok: false, error: 'Error sintético' }));
    expect(notifications.error).toHaveBeenCalledWith(
      'No se pudo descargar el egreso',
      'Error sintético'
    );
    const retry = screen.getByRole('button', { name: /Descargar PDF del egreso/ });
    expect(retry).toBeEnabled();
    expect(retry).toHaveTextContent('Egreso');
    fireEvent.click(retry);
    await waitFor(() => expect(notifications.success).toHaveBeenCalledOnce());
    expect(downloadReport).toHaveBeenCalledTimes(2);
  });
});
