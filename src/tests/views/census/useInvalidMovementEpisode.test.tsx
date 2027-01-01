// @vitest-environment jsdom
import { act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useInvalidMovementEpisode } from '@/features/census/hooks/useInvalidMovementEpisode';
import { TRANSFER_INVALID_CONFIRM_DIALOG } from '@/features/census/controllers/censusMovementActionConfirmController';
import type { AccreditedEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { CensusTestHarness, createCensusTestUIValue } from '@/tests/support/censusTestHarness';
import { createAuthRenderHook, createTestAuthValue } from '@/tests/support/authTestContext';

const uiMocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));
const markInvalidMock = vi.hoisted(() => vi.fn());
const cleanPreviousDayMock = vi.hoisted(() => vi.fn());

vi.unmock('@/context/AuthContext');

vi.mock('@/hooks/useStabilityRules', () => ({
  useStabilityRules: () => ({ canPerformActions: true }),
}));
vi.mock('@/services/census/invalidClinicalEpisodeService', () => ({
  markClinicalEpisodeInvalid: markInvalidMock,
}));
vi.mock('@/features/census/controllers/invalidEpisodePreviousDayCleanup', () => ({
  cleanAndDescribePreviousDay: cleanPreviousDayMock,
}));

const ui = createCensusTestUIValue(uiMocks);
const wrapper = ({ children }: { children: ReactNode }) => (
  <CensusTestHarness ui={ui}>{children}</CensusTestHarness>
);
const renderHook = createAuthRenderHook(createTestAuthValue({ role: 'admin' }), wrapper);

describe('useInvalidMovementEpisode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    uiMocks.confirm.mockResolvedValue(true);
    markInvalidMock.mockResolvedValue(undefined);
    cleanPreviousDayMock.mockResolvedValue(null);
  });

  it('aborts before previous-day cleanup when deleting the current movement fails', async () => {
    const deleteMovement = vi.fn().mockResolvedValue(false);
    const { result } = renderHook(() =>
      useInvalidMovementEpisode({
        recordDate: '2026-12-29',
        confirmDialog: TRANSFER_INVALID_CONFIRM_DIALOG,
        resolveBedId: (item: { id: string; bedId: string }) => item.bedId,
        deleteMovement,
      })
    );

    await act(async () => {
      await result.current.handleMarkMovementInvalid?.(
        { id: 't-1', bedId: 'R2' },
        'ep_test_invalid' as AccreditedEpisodeId
      );
    });

    expect(markInvalidMock).toHaveBeenCalledWith({
      clinicalEpisodeId: 'ep_test_invalid',
      censusDate: '2026-12-29',
      bedId: 'R2',
    });
    expect(deleteMovement).toHaveBeenCalledWith('t-1');
    expect(cleanPreviousDayMock).not.toHaveBeenCalled();
    expect(uiMocks.error).toHaveBeenCalledWith(
      'No se pudo eliminar el registro',
      expect.stringContaining('no se pudo quitar')
    );
  });

  it('cleans previous day and surfaces warning when deletion succeeds', async () => {
    const deleteMovement = vi.fn().mockResolvedValue(true);
    cleanPreviousDayMock.mockResolvedValue('El 28-12-2026 está firmado y no se modificó.');
    const { result } = renderHook(() =>
      useInvalidMovementEpisode({
        recordDate: '2026-12-29',
        confirmDialog: TRANSFER_INVALID_CONFIRM_DIALOG,
        resolveBedId: (item: { id: string; bedId: string }) => item.bedId,
        deleteMovement,
      })
    );

    await act(async () => {
      await result.current.handleMarkMovementInvalid?.(
        { id: 't-2', bedId: 'R3' },
        'ep_test_valid' as AccreditedEpisodeId
      );
    });

    expect(cleanPreviousDayMock).toHaveBeenCalledWith({
      censusDate: '2026-12-29',
      clinicalEpisodeId: 'ep_test_valid',
    });
    expect(uiMocks.warning).toHaveBeenCalledWith(
      'Revisar el día anterior',
      'El 28-12-2026 está firmado y no se modificó.'
    );
  });
});
