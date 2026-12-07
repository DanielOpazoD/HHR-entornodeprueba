import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetDynamicRoleForEmail, mockEmitAuthOperationalEvent, mockRecordAuthOperationalError } =
  vi.hoisted(() => ({
    mockGetDynamicRoleForEmail: vi.fn(),
    mockEmitAuthOperationalEvent: vi.fn(),
    mockRecordAuthOperationalError: vi.fn(),
  }));

vi.mock('@/services/auth/authRoleLookup', () => ({
  getDynamicRoleForEmail: (email: string) => mockGetDynamicRoleForEmail(email),
}));

vi.mock('@/services/auth/authOperationalTelemetry', () => ({
  emitAuthOperationalEvent: (...args: unknown[]) => mockEmitAuthOperationalEvent(...args),
  recordAuthOperationalError: (...args: unknown[]) => mockRecordAuthOperationalError(...args),
}));

import { resolveGeneralLoginAccessForEmail } from '@/services/auth/authPolicy';

describe('authPolicy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDynamicRoleForEmail.mockResolvedValue('doctor_specialist');
  });

  it('uses the fresh dynamic lookup and normalizes the email', async () => {
    await expect(resolveGeneralLoginAccessForEmail(' Doctor@Hospital.cl ')).resolves.toEqual({
      allowed: true,
      role: 'doctor_specialist',
      resolution: 'authorized',
    });

    expect(mockGetDynamicRoleForEmail).toHaveBeenCalledWith('doctor@hospital.cl');
  });

  it('returns unauthorized and emits telemetry when no dynamic role exists', async () => {
    mockGetDynamicRoleForEmail.mockResolvedValueOnce(null);

    await expect(resolveGeneralLoginAccessForEmail('unknown@hospital.cl')).resolves.toEqual({
      allowed: false,
      resolution: 'unauthorized',
    });

    expect(mockEmitAuthOperationalEvent).toHaveBeenCalledWith(
      'resolve_general_login_access',
      'unauthorized',
      expect.objectContaining({
        code: 'auth_email_not_authorized',
        context: { email: 'unknown@hospital.cl', source: 'none' },
      })
    );
  });
});
