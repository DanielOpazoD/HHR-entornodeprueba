import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { featureFlags } from '@/services/utils/featureFlags';

const mocks = vi.hoisted(() => ({
  validateSession: vi.fn(),
  uploadPhoto: vi.fn(),
  useWoundCareHistory: vi.fn(),
  deletePhoto: vi.fn(),
}));

vi.mock('@/features/wound-care/services/woundCareMobileUploadService', () => ({
  validateWoundCareMobileUploadSession: mocks.validateSession,
  uploadWoundCareMobilePhoto: mocks.uploadPhoto,
}));

vi.mock('@/features/wound-care/hooks/useWoundCareHistory', () => ({
  useWoundCareHistory: (...args: unknown[]) => mocks.useWoundCareHistory(...args),
}));

vi.mock('@/features/wound-care/hooks/useWoundCareUpload', () => ({
  useWoundCareUpload: () => ({ deletePhoto: mocks.deletePhoto }),
}));

import { WoundCareModal } from '@/features/wound-care/components/WoundCareModal';
import { WoundCareMobileUploadView } from '@/features/wound-care/components/WoundCareMobileUploadView';

const EPISODE_CONTEXT = {
  episodeKey: '2026-04-19_ep1',
  patientRut: '12345678-9',
  patientName: 'Paciente Prueba',
  recordDate: '2026-04-19',
  bedId: 'R1',
};

describe('wound-care mobile QR upload feature flag', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    featureFlags.resetAll();
    mocks.useWoundCareHistory.mockReturnValue({
      episodes: [],
      isLoading: false,
      isRefreshingPhotos: false,
      isRefreshingConsents: false,
      photosError: null,
      consentsError: null,
      reload: vi.fn(),
      reloadConsents: vi.fn(),
      applyPhotoDescription: vi.fn(),
      applyDeletedPhoto: vi.fn(),
      applyUploadedPhoto: vi.fn(),
      applyUploadedConsent: vi.fn(),
    });
  });

  afterEach(() => {
    featureFlags.resetAll();
  });

  it('hides the Ver QR button in WoundCareModal by default and shows it when flag is enabled', () => {
    render(
      <WoundCareModal
        isOpen
        onClose={vi.fn()}
        patientName="Paciente Prueba"
        patientRut="12345678-9"
        episodeContext={EPISODE_CONTEXT}
      />
    );

    expect(screen.queryByRole('button', { name: /Ver QR/i })).not.toBeInTheDocument();

    act(() => {
      featureFlags.enable('WOUND_CARE_MOBILE_UPLOAD');
    });

    expect(screen.getByRole('button', { name: /Ver QR/i })).toBeInTheDocument();
  });

  it('renders a calm disabled notice without validating QR sessions on the mobile route when disabled', () => {
    render(<WoundCareMobileUploadView />);

    expect(
      screen.getByText(/La carga móvil por QR está deshabilitada temporalmente/i)
    ).toBeInTheDocument();
    expect(mocks.validateSession).not.toHaveBeenCalled();
  });
});
