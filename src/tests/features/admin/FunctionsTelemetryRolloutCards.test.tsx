// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  DailyRecordAuthorityRolloutCard,
  RayenClinicalEnrichmentRolloutCard,
} from '@/features/admin/components/FunctionsTelemetryView';
import type {
  DailyRecordAuthorityRolloutSummary,
  RayenClinicalEnrichmentRolloutSummary,
} from '@/features/admin/types/functionsTelemetry';

const makeAuthoritySummary = (
  overrides: Partial<DailyRecordAuthorityRolloutSummary> = {}
): DailyRecordAuthorityRolloutSummary => ({
  total: 5,
  shadowRuns: 5,
  enforcedWrites: 0,
  successCount: 5,
  failureCount: 0,
  blockedCount: 0,
  permissionDeniedCount: 0,
  fallbackEpisodeKeys: 1,
  degenerateFallbackEpisodeKeys: 0,
  lastEntryAt: '2026-05-14T10:04:00.000Z',
  recommendation: 'ready_for_enforced',
  ...overrides,
});

const makeEnrichmentSummary = (
  overrides: Partial<RayenClinicalEnrichmentRolloutSummary> = {}
): RayenClinicalEnrichmentRolloutSummary => ({
  parityContractVersion: 2,
  total: 4,
  enforcedWrites: 4,
  failureCount: 0,
  blockedCount: 0,
  permissionDeniedCount: 0,
  evidenceHours: 9,
  cleanWindowRuns: 4,
  cleanEnforcedWrites: 4,
  cleanEvidenceHours: 9,
  recommendation: 'monitor_enforced',
  ...overrides,
});

describe('DailyRecordAuthorityRolloutCard', () => {
  it('shows shadow rollout evidence when authority telemetry is ready for enforced mode', () => {
    render(<DailyRecordAuthorityRolloutCard summary={makeAuthoritySummary()} />);

    expect(screen.getByText('Autoridad censo diario')).toBeInTheDocument();
    expect(screen.getByText('Listo para enforced')).toBeInTheDocument();
    expect(screen.getByText('Shadow')).toBeInTheDocument();
    expect(screen.getAllByText('5').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Fallback episodeKey/)).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('surfaces blocking evidence before enabling enforced mode', () => {
    render(
      <DailyRecordAuthorityRolloutCard
        summary={makeAuthoritySummary({
          failureCount: 1,
          blockedCount: 1,
          permissionDeniedCount: 1,
          degenerateFallbackEpisodeKeys: 2,
          recommendation: 'investigate',
        })}
      />
    );

    expect(screen.getByText('Investigar antes de activar')).toBeInTheDocument();
    expect(screen.getByText('Bloqueos')).toBeInTheDocument();
    expect(screen.getByText('Permisos')).toBeInTheDocument();
    expect(screen.getByText('Fallback degenerado')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
  });
});

describe('RayenClinicalEnrichmentRolloutCard', () => {
  it('shows confirmed transactional batch monitoring', () => {
    render(<RayenClinicalEnrichmentRolloutCard summary={makeEnrichmentSummary()} />);

    expect(screen.getByText('Lote clínico transaccional')).toBeInTheDocument();
    expect(screen.getByText('Lote activo en monitoreo')).toBeInTheDocument();
    expect(screen.queryByText('Shadow')).not.toBeInTheDocument();
    expect(screen.getByText('Permisos denegados')).toBeInTheDocument();
    expect(screen.getByText(/contrato v2/i)).toBeInTheDocument();
    expect(screen.getByText(/la racha muestra ejecuciones sin fallos/i)).toBeInTheDocument();
    expect(screen.getAllByText('9')).toHaveLength(2);
  });

  it('surfaces mismatches as blocking evidence', () => {
    render(
      <RayenClinicalEnrichmentRolloutCard
        summary={makeEnrichmentSummary({
          recommendation: 'investigate',
        })}
      />
    );

    expect(screen.getByText('Revisar fallos del lote')).toBeInTheDocument();
  });
});
